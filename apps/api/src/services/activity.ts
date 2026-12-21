import { setTimeout as sleep } from 'node:timers/promises';
import type { Dashboard } from '@iam/contracts';
import type { FastifyBaseLogger } from 'fastify';
import type { AuditLog } from '../audit.ts';
import { CLIENTS } from '../config.ts';
import { type Db, transaction } from '../db.ts';
import type { Directory } from '../directory.ts';
import type { KeycloakClient } from '../keycloak/client.ts';
import type { AdminEventRep, EventRep } from '../keycloak/types.ts';
import { allGroups } from '../provision/access.ts';
import type { AppService } from './apps.ts';

const PAGE = 100;
const MAX_PAGES = 50;
/** Routine token traffic. Failures of the same kinds are kept. */
const NOISE = new Set([
  'CODE_TO_TOKEN',
  'REFRESH_TOKEN',
  'INTROSPECT_TOKEN',
  'PUSHED_AUTHORIZATION_REQUEST',
  'USER_INFO_REQUEST',
]);

interface ActivityRow {
  eventId: string;
  at: Date;
  kind: 'sign-in' | 'admin';
  type: string;
  username: string | null;
  userId: string | null;
  clientId: string | null;
  ip: string | null;
  error: string | null;
  detail: Record<string, unknown>;
}

/**
 * Copies Keycloak's events into the console database, which makes them searchable, countable and
 * independent of Keycloak's own retention. Keycloak has no cursor, so pages are read newest first
 * until one contains an event that is already stored.
 */
export class ActivityCollector {
  readonly #db: Db;
  readonly #kc: KeycloakClient;
  readonly #log: FastifyBaseLogger;

  constructor(db: Db, kc: KeycloakClient, log: FastifyBaseLogger) {
    this.#db = db;
    this.#kc = kc;
    this.#log = log;
  }

  /** Runs until the signal aborts. A failed round is logged and retried on the next one. */
  async run(signal: AbortSignal, intervalMs = 5000): Promise<void> {
    while (!signal.aborted) {
      try {
        await this.collect();
      } catch (error) {
        this.#log.warn({ err: error }, 'activity could not be collected');
      }
      await sleep(intervalMs, undefined, { signal }).catch(() => {});
    }
  }

  async collect(): Promise<void> {
    const ownClients = await this.#ownClients();
    const signIns = await this.#newRows<EventRep>('/events', (event) => {
      if (NOISE.has(event.type) || event.clientId === CLIENTS.service) return undefined;
      const { username, ...detail } = event.details ?? {};
      return {
        kind: 'sign-in',
        type: event.type,
        username: username ?? null,
        userId: event.userId ?? null,
        clientId: event.clientId ?? null,
        ip: event.ipAddress ?? null,
        error: event.error ?? null,
        detail: pick(detail, [
          'auth_method',
          'credential_type',
          'identity_provider',
          'reason',
          'impersonator',
        ]),
      };
    });
    // Changes made through this console are in the audit trail with the real person's name. What is
    // left here are changes made behind its back, for example in Keycloak's own admin console.
    const changes = await this.#newRows<AdminEventRep>('/admin-events', (event) => {
      if (ownClients.has(event.authDetails?.clientId ?? '')) return undefined;
      return {
        kind: 'admin',
        type: `${event.operationType} ${event.resourceType}`,
        username: null,
        userId: event.authDetails?.userId ?? null,
        clientId: null,
        ip: event.authDetails?.ipAddress ?? null,
        error: event.error ?? null,
        detail: { resource: event.resourcePath },
      };
    });
    await this.#store([...signIns, ...changes].sort((a, b) => a.at.getTime() - b.at.getTime()));
  }

  async #ownClients(): Promise<Set<string>> {
    const [realm, [service]] = await Promise.all([
      this.#kc.get<{ attributes?: Record<string, string> }>(''),
      this.#kc.get<{ id: string }[]>('/clients', { clientId: CLIENTS.service }),
    ]);
    return new Set([service?.id ?? '', realm.attributes?.['iam.provisionerClient'] ?? '']);
  }

  async #newRows<T extends { id?: string; time: number }>(
    path: string,
    map: (event: T) => Omit<ActivityRow, 'eventId' | 'at'> | undefined,
  ): Promise<ActivityRow[]> {
    const rows: ActivityRow[] = [];
    for (let page = 0; page < MAX_PAGES; page++) {
      const events = await this.#kc.get<T[]>(path, { first: page * PAGE, max: PAGE });
      const mapped = events.flatMap((event) => {
        const row = map(event);
        return row
          ? [{ ...row, eventId: event.id ?? `${path}:${event.time}`, at: new Date(event.time) }]
          : [];
      });
      const { rows: known } = await this.#db.query<{ event_id: string }>(
        'SELECT event_id FROM activity WHERE event_id = ANY($1)',
        [mapped.map((r) => r.eventId)],
      );
      const seen = new Set(known.map((k) => k.event_id));
      rows.push(...mapped.filter((r) => !seen.has(r.eventId)));
      if (events.length < PAGE || seen.size > 0) break;
    }
    return rows;
  }

  async #store(rows: ActivityRow[]): Promise<void> {
    if (rows.length === 0) return;
    await transaction(this.#db, async (client) => {
      for (const r of rows) {
        await client.query(
          `INSERT INTO activity (event_id, at, kind, type, username, user_id, client_id, ip, error, detail)
           VALUES ($1, $2, $3, $4,
             coalesce($5, (SELECT username FROM activity WHERE user_id = $6 AND username IS NOT NULL ORDER BY id DESC LIMIT 1)),
             $6, $7, $8, $9, $10)
           ON CONFLICT (event_id) DO NOTHING`,
          [r.eventId, r.at, r.kind, r.type, r.username, r.userId, r.clientId, r.ip, r.error, r.detail],
        );
      }
    });
  }
}

function pick(source: Record<string, string>, keys: string[]): Record<string, string> {
  return Object.fromEntries(Object.entries(source).filter(([key]) => keys.includes(key)));
}

export class DashboardService {
  readonly #db: Db;
  readonly #kc: KeycloakClient;
  readonly #directory: Directory;
  readonly #apps: AppService;
  readonly #audit: AuditLog;

  constructor(db: Db, kc: KeycloakClient, directory: Directory, apps: AppService, audit: AuditLog) {
    this.#db = db;
    this.#kc = kc;
    this.#directory = directory;
    this.#apps = apps;
    this.#audit = audit;
  }

  async load(includeAudit: boolean): Promise<Dashboard> {
    const [total, disabled, groups, apps, sessions, signIns, suspicious, recent, directoryReachable] =
      await Promise.all([
        this.#kc.get<number>('/users/count'),
        this.#kc.get<number>('/users/count', { enabled: false }),
        allGroups(this.#kc),
        this.#apps.list(),
        this.#kc.get<{ clientId: string; active: string }[]>('/client-session-stats'),
        this.#signIns(),
        this.#suspicious(),
        includeAudit ? this.#audit.list({ limit: 8 }) : null,
        this.#directory.ping().then(
          () => true,
          () => false,
        ),
      ]);
    return {
      users: { total, disabled },
      groups: groups.length,
      apps: apps.filter((a) => !a.builtIn).length,
      activeSessions: sessions
        .map((s) => ({ app: s.clientId, count: Number(s.active) }))
        .sort((a, b) => b.count - a.count),
      signIns,
      suspicious,
      recentChanges: recent?.items ?? null,
      directoryReachable,
    };
  }

  async #signIns(): Promise<Dashboard['signIns']> {
    const { rows } = await this.#db.query<Dashboard['signIns'][number]>(`
      SELECT hour, count(a.id) FILTER (WHERE a.type = 'LOGIN')::int AS success,
             count(a.id) FILTER (WHERE a.type = 'LOGIN_ERROR')::int AS failed
      FROM generate_series(date_trunc('hour', now()) - interval '23 hours', date_trunc('hour', now()), '1 hour') AS hour
      LEFT JOIN activity a ON a.kind = 'sign-in' AND a.type IN ('LOGIN', 'LOGIN_ERROR')
        AND a.at >= hour AND a.at < hour + interval '1 hour'
      GROUP BY hour ORDER BY hour`);
    return rows;
  }

  /** Many failures on one account suggest guessing. Many from one address suggest password spraying. */
  async #suspicious(): Promise<Dashboard['suspicious']> {
    const { rows } = await this.#db.query<Dashboard['suspicious'][number]>(`
      WITH failures AS (
        SELECT username, ip, at FROM activity
        WHERE type = 'LOGIN_ERROR' AND at > now() - interval '1 hour'
      )
      SELECT username AS subject, 'account' AS kind, count(*)::int AS failures, max(at) AS "lastAt"
        FROM failures WHERE username IS NOT NULL GROUP BY username HAVING count(*) >= 3
      UNION ALL
      SELECT ip, 'address', count(*)::int, max(at)
        FROM failures WHERE ip IS NOT NULL GROUP BY ip HAVING count(DISTINCT username) >= 5
      ORDER BY failures DESC LIMIT 10`);
    return rows;
  }
}
