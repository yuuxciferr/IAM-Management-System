import type { Permission } from '@iam/contracts';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { CLIENTS, type Config, MFA_ACR } from '../config.ts';
import { forbidden, HttpError } from '../errors.ts';
import { Sealer } from './crypto.ts';
import { type AccessClaims, type Oidc, permissionsOf } from './oidc.ts';
import type { SessionStore } from './sessions.ts';

export interface Actor {
  id: string;
  username: string;
  name: string;
  email: string;
  permissions: ReadonlySet<Permission>;
}

declare module 'fastify' {
  interface FastifyRequest {
    /** Set by `authenticate` before any /api handler runs. */
    actor: Actor;
  }
}

const SESSION_COOKIE = '__Host-iam';
const LOGIN_COOKIE = '__Host-iam-login';
/** Changes are authorised with permissions no older than this many seconds. */
const WRITE_TOKEN_AGE = 15;

interface LoginState {
  state: string;
  nonce: string;
  verifier: string;
  returnTo: string;
  at: number;
}

export interface AuthDependencies {
  config: Config;
  oidc: Oidc;
  sessions: SessionStore;
  sessionKey: string;
}

export function registerAuth(app: FastifyInstance, deps: AuthDependencies) {
  const { config, oidc, sessions } = deps;
  const sealer = new Sealer(deps.sessionKey, 'console-login-state');
  const cookie = { path: '/', secure: true, httpOnly: true } as const;
  const strict = { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } };

  app.get<{ Querystring: { returnTo?: string } }>('/auth/login', strict, async (request, reply) => {
    const { url, ...secrets } = await oidc.start();
    const login: LoginState = { ...secrets, returnTo: safePath(request.query.returnTo), at: Date.now() };
    // Lax, because the browser returns here through a redirect from the identity provider.
    reply.setCookie(LOGIN_COOKIE, sealer.seal(login).toString('base64url'), {
      ...cookie,
      sameSite: 'lax',
      maxAge: 900,
    });
    return reply.header('cache-control', 'no-store').redirect(url);
  });

  app.get('/auth/callback', strict, async (request, reply) => {
    const login = sealer.open<LoginState>(Buffer.from(request.cookies[LOGIN_COOKIE] ?? '', 'base64url'));
    reply.clearCookie(LOGIN_COOKIE, cookie).header('cache-control', 'no-store');
    if (!login || Date.now() - login.at > 900_000) return reply.redirect('/?error=expired');
    try {
      const tokens = await oidc.finish(new URL(request.url, config.consoleOrigin), login);
      const claims = await oidc.verifyAccessToken(tokens.access_token);
      requireSecondFactor(config, claims);
      const previous = request.cookies[SESSION_COOKIE];
      if (previous) await sessions.destroy(previous);
      const session = await sessions.create(tokens, claims);
      reply.setCookie(SESSION_COOKIE, session.id, { ...cookie, sameSite: 'strict', maxAge: session.maxAge });
      return reply.redirect(login.returnTo);
    } catch (error) {
      request.log.warn({ err: error }, 'sign-in failed');
      return reply.redirect('/?error=signin');
    }
  });

  app.post('/auth/logout', strict, async (request, reply) => {
    assertSameOrigin(config, request);
    const id = request.cookies[SESSION_COOKIE];
    const idToken = id ? await sessions.destroy(id) : undefined;
    reply.clearCookie(SESSION_COOKIE, cookie);
    return { url: idToken ? oidc.logoutUrl(idToken) : `${config.consoleOrigin}/` };
  });

  // Reached from Keycloak over the container network. The gateway does not expose it.
  app.post<{ Body: { logout_token?: string } }>('/auth/backchannel-logout', async (request, reply) => {
    reply.header('cache-control', 'no-store');
    try {
      await sessions.destroyByIdentity(await oidc.verifyLogoutToken(request.body?.logout_token ?? ''));
      return reply.code(200).send();
    } catch (error) {
      request.log.warn({ err: error }, 'logout token rejected');
      return reply.code(400).send({ error: 'invalid_request' });
    }
  });

  app.decorateRequest('actor', null as unknown as Actor);

  return async function authenticate(request: FastifyRequest): Promise<void> {
    const write = !['GET', 'HEAD'].includes(request.method);
    const header = request.headers.authorization;
    const claims = header?.startsWith('Bearer ')
      ? await fromBearer(header.slice(7), write)
      : await fromSession(request, write);
    request.actor = {
      id: claims.sub,
      username: claims.preferred_username ?? claims.sub,
      name: claims.name ?? claims.preferred_username ?? claims.sub,
      email: claims.email ?? '',
      permissions: permissionsOf(claims),
    };
  };

  async function fromSession(request: FastifyRequest, write: boolean): Promise<AccessClaims> {
    if (write) assertSameOrigin(config, request);
    const id = request.cookies[SESSION_COOKIE];
    // Refreshing re-evaluates the account and its roles, so revoked access stops working for
    // changes at once and for reads when the short-lived token runs out.
    const token = id ? await sessions.accessToken(id, write ? WRITE_TOKEN_AGE : undefined) : undefined;
    if (!token) throw new HttpError(401, 'unauthenticated', 'Sign in to continue');
    const claims = await oidc.verifyAccessToken(token);
    requireSecondFactor(config, claims);
    return claims;
  }

  /** Automation: service accounts only. A person's token obtained by another application is refused. */
  async function fromBearer(token: string, write: boolean): Promise<AccessClaims> {
    let claims: AccessClaims;
    try {
      claims = await oidc.verifyAccessToken(token);
    } catch {
      throw new HttpError(401, 'invalid_token', 'The access token is not valid');
    }
    const isService = claims.preferred_username === `service-account-${claims.azp}`;
    if (!isService || claims.azp === CLIENTS.console)
      throw forbidden('Only service accounts may use bearer tokens');
    if (write && !(await oidc.isActive(token))) {
      throw new HttpError(401, 'invalid_token', 'The access token has been revoked');
    }
    return claims;
  }
}

export function requirePermission(...needed: Permission[]) {
  return async (request: FastifyRequest) => {
    const missing = needed.filter((p) => !request.actor.permissions.has(p));
    if (missing.length) throw forbidden(`This needs the permission ${missing.join(', ')}`);
  };
}

/** Sibling subdomains count as same-site, so SameSite cookies alone would not stop forged requests. */
function assertSameOrigin(config: Config, request: FastifyRequest) {
  if (request.headers.origin !== config.consoleOrigin) throw forbidden('Cross-origin request refused');
}

function requireSecondFactor(config: Config, claims: AccessClaims) {
  if (config.requireMfa && claims.acr !== MFA_ACR) {
    throw new HttpError(401, 'mfa_required', 'Sign in with a second factor');
  }
}

/** Only paths on this site, so the login endpoint cannot be used as an open redirect. */
export function safePath(value: string | undefined): string {
  if (!value?.startsWith('/')) return '/';
  const url = new URL(value, 'https://console.invalid');
  // Checked after normalisation: "/.//evil.example" turns into a protocol-relative "//evil.example".
  if (url.origin !== 'https://console.invalid' || url.pathname.startsWith('//')) return '/';
  return url.pathname + url.search;
}
