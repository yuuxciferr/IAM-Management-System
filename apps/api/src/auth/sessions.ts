import type { TokenEndpointResponse } from 'openid-client';
import { type Db, transaction } from '../db.ts';
import { randomId, Sealer, sha256 } from './crypto.ts';
import type { AccessClaims, Oidc } from './oidc.ts';

interface Tokens {
  access: string;
  refresh: string;
  id: string;
}

interface Row {
  tokens: Buffer;
  token_issued_at: Date;
  token_expires_at: Date;
}

/** Matches the realm's absolute session limit. Keycloak enforces the idle limit through refresh. */
const MAX_AGE_SECONDS = 36_000;

/** Server-side sessions. The browser holds a random reference and never sees a token. */
export class SessionStore {
  readonly #db: Db;
  readonly #oidc: Oidc;
  readonly #sealer: Sealer;

  constructor(db: Db, oidc: Oidc, key: string) {
    this.#db = db;
    this.#oidc = oidc;
    this.#sealer = new Sealer(key, 'console-session-tokens');
  }

  async create(
    response: TokenEndpointResponse,
    claims: AccessClaims,
  ): Promise<{ id: string; maxAge: number }> {
    const id = randomId();
    const tokens = toTokens(response);
    await this.#db.query(
      `INSERT INTO console_session (id_hash, user_id, idp_session_id, tokens, token_issued_at, token_expires_at, expires_at)
       VALUES ($1, $2, $3, $4, now(), now() + make_interval(secs => $5), now() + make_interval(secs => $6))`,
      [
        sha256(id),
        claims.sub,
        claims.sid ?? '',
        this.#sealer.seal(tokens),
        response.expires_in ?? 60,
        MAX_AGE_SECONDS,
      ],
    );
    return { id, maxAge: MAX_AGE_SECONDS };
  }

  /**
   * Returns a valid access token, refreshing it when it is about to expire or older than
   * `maxTokenAge` seconds. The row lock keeps parallel requests from using a refresh token twice,
   * which Keycloak would treat as theft.
   */
  async accessToken(id: string, maxTokenAge = Number.POSITIVE_INFINITY): Promise<string | undefined> {
    const hash = sha256(id);
    const read = `SELECT tokens, token_issued_at, token_expires_at FROM console_session
                  WHERE id_hash = $1 AND expires_at > now()`;
    const fresh = (row: Row) =>
      row.token_expires_at.getTime() - Date.now() > 20_000 &&
      Date.now() - row.token_issued_at.getTime() <= maxTokenAge * 1000;

    const { rows } = await this.#db.query<Row>(read, [hash]);
    const current = rows[0];
    if (!current) return undefined;
    if (fresh(current)) return this.#open(current)?.access;

    return transaction(this.#db, async (client) => {
      const locked = (await client.query<Row>(`${read} FOR UPDATE`, [hash])).rows[0];
      if (!locked) return undefined;
      const tokens = this.#open(locked);
      if (!tokens) return undefined;
      if (fresh(locked)) return tokens.access;

      let response: TokenEndpointResponse;
      try {
        response = await this.#oidc.refresh(tokens.refresh);
      } catch (error) {
        // A definite "no" from Keycloak ends the session. An outage does not.
        if ((error as { error?: string }).error !== 'invalid_grant') throw error;
        await client.query('DELETE FROM console_session WHERE id_hash = $1', [hash]);
        return undefined;
      }
      const next = toTokens(response, tokens);
      await client.query(
        `UPDATE console_session SET tokens = $2, token_issued_at = now(),
           token_expires_at = now() + make_interval(secs => $3) WHERE id_hash = $1`,
        [hash, this.#sealer.seal(next), response.expires_in ?? 60],
      );
      return next.access;
    });
  }

  /** Ends the local session and returns the id token needed for single logout. */
  async destroy(id: string): Promise<string | undefined> {
    const { rows } = await this.#db.query<Row>(
      'DELETE FROM console_session WHERE id_hash = $1 RETURNING tokens',
      [sha256(id)],
    );
    return rows[0] && this.#open(rows[0])?.id;
  }

  async destroyByIdentity(identity: { sid?: string; sub?: string }): Promise<void> {
    if (identity.sid) {
      await this.#db.query('DELETE FROM console_session WHERE idp_session_id = $1', [identity.sid]);
    } else if (identity.sub) {
      await this.#db.query('DELETE FROM console_session WHERE user_id = $1', [identity.sub]);
    }
  }

  async purge(): Promise<void> {
    await this.#db.query('DELETE FROM console_session WHERE expires_at < now()');
  }

  #open(row: Pick<Row, 'tokens'>): Tokens | undefined {
    return this.#sealer.open<Tokens>(row.tokens);
  }
}

function toTokens(response: TokenEndpointResponse, previous?: Tokens): Tokens {
  const refresh = response.refresh_token ?? previous?.refresh;
  const id = response.id_token ?? previous?.id;
  if (!refresh || !id) throw new Error('The token response is incomplete');
  return { access: response.access_token, refresh, id };
}
