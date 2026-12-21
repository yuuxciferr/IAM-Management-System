import { CONSOLE_API_CLIENT, isPermission, type Permission } from '@iam/contracts';
import { createRemoteJWKSet, type JWTPayload, jwtVerify } from 'jose';
import * as client from 'openid-client';
import { CLIENTS, type Config, MFA_ACR, secret } from '../config.ts';

export interface AccessClaims extends JWTPayload {
  sub: string;
  typ?: string;
  azp?: string;
  sid?: string;
  acr?: string;
  preferred_username?: string;
  name?: string;
  email?: string;
  resource_access?: Record<string, { roles?: string[] }>;
}

/**
 * OpenID Connect against one realm. Browsers use the public issuer. Server-to-server calls use the
 * internal address, so no traffic hairpins through the gateway. Tokens always carry the public issuer.
 */
export class Oidc {
  readonly #config: Config;
  readonly #configuration: client.Configuration;
  readonly #keys: ReturnType<typeof createRemoteJWKSet>;

  constructor(config: Config) {
    this.#config = config;
    const { issuer, internalIssuer } = config.keycloak;
    const internal = `${internalIssuer}/protocol/openid-connect`;
    this.#configuration = new client.Configuration(
      {
        issuer,
        authorization_endpoint: `${issuer}/protocol/openid-connect/auth`,
        end_session_endpoint: `${issuer}/protocol/openid-connect/logout`,
        token_endpoint: `${internal}/token`,
        introspection_endpoint: `${internal}/token/introspect`,
        pushed_authorization_request_endpoint: `${internal}/ext/par/request`,
        jwks_uri: `${internal}/certs`,
        authorization_response_iss_parameter_supported: true,
        code_challenge_methods_supported: ['S256'],
      },
      CLIENTS.console,
      { id_token_signed_response_alg: 'RS256' },
      client.ClientSecretPost(secret('oidc_console_secret')),
    );
    // Plain HTTP is limited to the private container network. See docs/security.md.
    client.allowInsecureRequests(this.#configuration);
    this.#keys = createRemoteJWKSet(new URL(`${internal}/certs`), { cooldownDuration: 5000 });
  }

  async start(): Promise<{ url: string; state: string; nonce: string; verifier: string }> {
    const state = client.randomState();
    const nonce = client.randomNonce();
    const verifier = client.randomPKCECodeVerifier();
    const url = await client.buildAuthorizationUrlWithPAR(this.#configuration, {
      redirect_uri: `${this.#config.consoleOrigin}/auth/callback`,
      scope: 'openid profile email',
      state,
      nonce,
      code_challenge: await client.calculatePKCECodeChallenge(verifier),
      code_challenge_method: 'S256',
      ...(this.#config.requireMfa ? { acr_values: MFA_ACR } : {}),
    });
    return { url: url.href, state, nonce, verifier };
  }

  finish(callback: URL, expected: { state: string; nonce: string; verifier: string }) {
    return client.authorizationCodeGrant(this.#configuration, callback, {
      expectedState: expected.state,
      expectedNonce: expected.nonce,
      pkceCodeVerifier: expected.verifier,
      idTokenExpected: true,
    });
  }

  refresh(refreshToken: string) {
    return client.refreshTokenGrant(this.#configuration, refreshToken);
  }

  async isActive(token: string): Promise<boolean> {
    return (await client.tokenIntrospection(this.#configuration, token)).active;
  }

  logoutUrl(idToken: string): string {
    return client.buildEndSessionUrl(this.#configuration, {
      id_token_hint: idToken,
      post_logout_redirect_uri: `${this.#config.consoleOrigin}/`,
    }).href;
  }

  async verifyAccessToken(token: string): Promise<AccessClaims> {
    const { payload } = await jwtVerify<AccessClaims>(token, this.#keys, {
      issuer: this.#config.keycloak.issuer,
      audience: CONSOLE_API_CLIENT,
      algorithms: ['RS256'],
      requiredClaims: ['sub', 'exp', 'azp'],
      clockTolerance: 5,
    });
    if (payload.typ !== 'Bearer') throw new Error('Not an access token');
    return payload;
  }

  /** OpenID Connect Back-Channel Logout 1.0, section 2.6. */
  async verifyLogoutToken(token: string): Promise<{ sid?: string; sub?: string }> {
    const { payload } = await jwtVerify(token, this.#keys, {
      issuer: this.#config.keycloak.issuer,
      audience: CLIENTS.console,
      algorithms: ['RS256'],
      requiredClaims: ['iat', 'jti', 'events'],
      maxTokenAge: '2 minutes',
      clockTolerance: 5,
    });
    const events = payload.events as Record<string, unknown>;
    if (!events['http://schemas.openid.net/event/backchannel-logout'] || 'nonce' in payload) {
      throw new Error('Not a logout token');
    }
    return { sid: payload.sid as string | undefined, sub: payload.sub };
  }
}

export function permissionsOf(claims: AccessClaims): Set<Permission> {
  return new Set((claims.resource_access?.[CONSOLE_API_CLIENT]?.roles ?? []).filter(isPermission));
}
