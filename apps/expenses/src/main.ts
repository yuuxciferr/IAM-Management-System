/**
 * A deliberately small business application that shows what single sign-on asks of a relying party:
 * send people to the identity provider, trust the signed token, and check permissions from it.
 * Sessions and claims live in memory because the point is the integration, not the application.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createRemoteJWKSet, type JWTPayload, jwtVerify } from 'jose';
import * as oidc from 'openid-client';
import { type Claim, page, type View } from './view.ts';

const CLIENT_ID = 'expenses';
const env = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable ${name}`);
  return value;
};
const suffix = `.${env('IAM_DOMAIN')}${process.env.HTTPS_PORT === '443' ? '' : `:${process.env.HTTPS_PORT}`}`;
const ORIGIN = `https://expenses${suffix}`;
const ISSUER = `https://auth${suffix}/realms/${env('KEYCLOAK_REALM')}`;
const BACKCHANNEL = `${env('KEYCLOAK_INTERNAL_URL')}/realms/${env('KEYCLOAK_REALM')}/protocol/openid-connect`;

const configuration = new oidc.Configuration(
  {
    issuer: ISSUER,
    authorization_endpoint: `${ISSUER}/protocol/openid-connect/auth`,
    end_session_endpoint: `${ISSUER}/protocol/openid-connect/logout`,
    token_endpoint: `${BACKCHANNEL}/token`,
    jwks_uri: `${BACKCHANNEL}/certs`,
    authorization_response_iss_parameter_supported: true,
  },
  CLIENT_ID,
  { id_token_signed_response_alg: 'RS256' },
  oidc.ClientSecretPost(readFileSync('/run/secrets/oidc_expenses_secret', 'utf8').trim()),
);
oidc.allowInsecureRequests(configuration);
const keys = createRemoteJWKSet(new URL(`${BACKCHANNEL}/certs`));

interface AccessToken extends JWTPayload {
  resource_access?: Record<string, { roles?: string[] }>;
}
interface Session {
  sub: string;
  sid: string;
  name: string;
  permissions: Set<string>;
  accessExpiresAt: number;
  refreshToken: string;
  idToken: string;
}

const sessions = new Map<string, Session>();
const logins = new Map<string, { state: string; nonce: string; verifier: string; at: number }>();
const claims: Claim[] = [];
const SESSION = '__Host-expenses';
const LOGIN = '__Host-expenses-login';

const cookies = (request: IncomingMessage) =>
  Object.fromEntries((request.headers.cookie ?? '').split('; ').map((c) => c.split('=', 2))) as Record<
    string,
    string
  >;
const setCookie = (name: string, value: string, sameSite: string, maxAge: number) =>
  `${name}=${value}; Path=/; Secure; HttpOnly; SameSite=${sameSite}; Max-Age=${maxAge}`;

function redirect(response: ServerResponse, location: string, setCookies: string[] = []) {
  response.writeHead(303, { location, 'set-cookie': setCookies, 'cache-control': 'no-store' }).end();
}

async function form(request: IncomingMessage): Promise<URLSearchParams> {
  let body = '';
  for await (const chunk of request) {
    body += chunk;
    if (body.length > 65_536) throw new Error('Request body too large');
  }
  return new URLSearchParams(body);
}

/** Permissions come from this application's own entry in the verified access token. */
async function permissionsFrom(accessToken: string): Promise<Set<string>> {
  const { payload } = await jwtVerify<AccessToken>(accessToken, keys, {
    issuer: ISSUER,
    algorithms: ['RS256'],
  });
  if (payload.azp !== CLIENT_ID) throw new Error('This token was issued to another application');
  return new Set(payload.resource_access?.[CLIENT_ID]?.roles ?? []);
}

async function login(response: ServerResponse) {
  for (const [key, entry] of logins) if (Date.now() - entry.at > 900_000) logins.delete(key);
  const key = randomBytes(24).toString('base64url');
  const entry = {
    state: oidc.randomState(),
    nonce: oidc.randomNonce(),
    verifier: oidc.randomPKCECodeVerifier(),
    at: Date.now(),
  };
  logins.set(key, entry);
  const url = oidc.buildAuthorizationUrl(configuration, {
    redirect_uri: `${ORIGIN}/callback`,
    scope: 'openid profile email',
    state: entry.state,
    nonce: entry.nonce,
    code_challenge: await oidc.calculatePKCECodeChallenge(entry.verifier),
    code_challenge_method: 'S256',
  });
  redirect(response, url.href, [setCookie(LOGIN, key, 'Lax', 900)]);
}

async function callback(request: IncomingMessage, response: ServerResponse) {
  const key = cookies(request)[LOGIN] ?? '';
  const entry = logins.get(key);
  logins.delete(key);
  if (!entry) return redirect(response, '/login');
  const tokens = await oidc.authorizationCodeGrant(configuration, new URL(request.url ?? '', ORIGIN), {
    expectedState: entry.state,
    expectedNonce: entry.nonce,
    pkceCodeVerifier: entry.verifier,
    idTokenExpected: true,
  });
  const identity = tokens.claims();
  if (!identity || !tokens.id_token || !tokens.refresh_token) throw new Error('Incomplete token response');
  const id = randomBytes(32).toString('base64url');
  sessions.set(id, {
    sub: identity.sub,
    sid: String(identity.sid ?? ''),
    name: String(identity.name ?? identity.preferred_username ?? identity.sub),
    permissions: await permissionsFrom(tokens.access_token),
    accessExpiresAt: Date.now() + (tokens.expires_in ?? 60) * 1000,
    refreshToken: tokens.refresh_token,
    idToken: tokens.id_token,
  });
  redirect(response, '/', [setCookie(SESSION, id, 'Lax', 36_000), setCookie(LOGIN, '', 'Lax', 0)]);
}

/** Refreshing is where a disabled account or a changed role reaches this application. */
const refreshing = new Map<string, Promise<Session | undefined>>();
function currentSession(request: IncomingMessage): Promise<Session | undefined> {
  const id = cookies(request)[SESSION] ?? '';
  const session = sessions.get(id);
  if (!session || session.accessExpiresAt > Date.now()) return Promise.resolve(session);
  const pending =
    refreshing.get(id) ??
    (async () => {
      try {
        const tokens = await oidc.refreshTokenGrant(configuration, session.refreshToken);
        session.permissions = await permissionsFrom(tokens.access_token);
        session.accessExpiresAt = Date.now() + (tokens.expires_in ?? 60) * 1000;
        session.refreshToken = tokens.refresh_token ?? session.refreshToken;
        return session;
      } catch {
        sessions.delete(id);
        return undefined;
      }
    })().finally(() => refreshing.delete(id));
  refreshing.set(id, pending);
  return pending;
}

/** OpenID Connect Back-Channel Logout. Only reachable through the container network. */
async function backchannelLogout(request: IncomingMessage, response: ServerResponse) {
  const token = (await form(request)).get('logout_token') ?? '';
  const { payload } = await jwtVerify(token, keys, {
    issuer: ISSUER,
    audience: CLIENT_ID,
    algorithms: ['RS256'],
    requiredClaims: ['events'],
  });
  const events = payload.events as Record<string, unknown>;
  if (!events['http://schemas.openid.net/event/backchannel-logout']) throw new Error('Not a logout token');
  for (const [id, session] of sessions) {
    if (payload.sid ? session.sid === payload.sid : session.sub === payload.sub) sessions.delete(id);
  }
  response.writeHead(200, { 'cache-control': 'no-store' }).end();
}

async function handle(request: IncomingMessage, response: ServerResponse) {
  const { pathname } = new URL(request.url ?? '/', ORIGIN);
  const route = `${request.method} ${pathname}`;
  if (route === 'GET /healthz') return void response.writeHead(200).end('ok');
  if (route === 'GET /login') return login(response);
  if (route === 'GET /callback') return callback(request, response);
  if (route === 'POST /backchannel-logout') return backchannelLogout(request, response);

  const session = await currentSession(request);
  if (route === 'GET /') {
    if (!session) return login(response);
    const view: View = { name: session.name, sub: session.sub, permissions: session.permissions, claims };
    response
      .writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'content-security-policy':
          "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https://auth" +
          `${suffix}; frame-ancestors 'none'; base-uri 'none'`,
      })
      .end(page(view));
    return;
  }

  if (request.method !== 'POST') return void response.writeHead(404).end('Not found');
  if (request.headers.origin !== ORIGIN)
    return void response.writeHead(403).end('Cross-origin request refused');
  if (!session) return redirect(response, '/login');
  const deny = (permission: string) => response.writeHead(403).end(`This needs the permission ${permission}`);
  const input = await form(request);

  if (pathname === '/claims') {
    if (!session.permissions.has('expenses:submit')) return void deny('expenses:submit');
    const amount = Number(input.get('amount'));
    const purpose = (input.get('purpose') ?? '').trim().slice(0, 200);
    if (purpose && Number.isFinite(amount) && amount > 0 && amount < 1e6 && claims.length < 500) {
      claims.unshift({
        id: randomUUID(),
        sub: session.sub,
        by: session.name,
        purpose,
        amount,
        approvedBy: null,
      });
    }
    return redirect(response, '/');
  }
  if (pathname === '/approve') {
    if (!session.permissions.has('expenses:approve')) return void deny('expenses:approve');
    const claim = claims.find((c) => c.id === input.get('id'));
    // Segregation of duties is a business rule, so it belongs to the application, not to the token.
    if (claim && claim.sub !== session.sub) claim.approvedBy ??= session.name;
    return redirect(response, '/');
  }
  if (pathname === '/logout') {
    sessions.delete(cookies(request)[SESSION] ?? '');
    const url = oidc.buildEndSessionUrl(configuration, {
      id_token_hint: session.idToken,
      post_logout_redirect_uri: `${ORIGIN}/`,
    });
    return redirect(response, url.href, [setCookie(SESSION, '', 'Lax', 0)]);
  }
  response.writeHead(404).end('Not found');
}

const server = createServer((request, response) => {
  handle(request, response).catch((error) => {
    console.error(JSON.stringify({ level: 'error', message: String(error) }));
    if (!response.headersSent) response.writeHead(400, { 'content-type': 'text/plain' });
    response.end('The request could not be completed. Go back and try again.');
  });
});
server.listen(3000, '0.0.0.0');
for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => server.close(() => process.exit(0)));
