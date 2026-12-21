import type { ActivityEntry, AuditEntry, Page } from '@iam/contracts';
import type { FastifyBaseLogger } from 'fastify';
import type { Db } from './db.ts';

export interface AuditEvent {
  actorId: string | null;
  actorName: string;
  action: string;
  targetType: string;
  targetId?: string | null;
  targetName?: string | null;
  outcome: AuditEntry['outcome'];
  detail?: Record<string, unknown>;
  ip: string | null;
  requestId: string;
}

const AUDIT_COLUMNS = `id::int, at, actor_id AS "actorId", actor_name AS "actorName", action,
  target_type AS "targetType", target_id AS "targetId", target_name AS "targetName",
  outcome, detail, ip, request_id AS "requestId"`;

export class AuditLog {
  readonly #db: Db;
  readonly #log: FastifyBaseLogger;

  constructor(db: Db, log: FastifyBaseLogger) {
    this.#db = db;
    this.#log = log;
  }

  /** Every entry also goes to the log stream, so a second copy exists outside the database. */
  async record(event: AuditEvent): Promise<void> {
    this.#log.info({ audit: event }, 'audit');
    try {
      await this.#db.query(
        `INSERT INTO audit_log (actor_id, actor_name, action, target_type, target_id, target_name,
           outcome, detail, ip, request_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
          event.actorId,
          event.actorName,
          event.action,
          event.targetType,
          event.targetId ?? null,
          event.targetName ?? null,
          event.outcome,
          event.detail ?? {},
          event.ip,
          event.requestId,
        ],
      );
    } catch (error) {
      this.#log.fatal({ err: error, audit: event }, 'audit entry could not be stored');
      throw error;
    }
  }

  async list(query: {
    before?: number;
    limit: number;
    search?: string;
    outcome?: string;
  }): Promise<Page<AuditEntry>> {
    const { rows } = await this.#db.query<AuditEntry>(
      `SELECT ${AUDIT_COLUMNS} FROM audit_log
       WHERE ($1::bigint IS NULL OR id < $1)
         AND ($2::text IS NULL OR outcome = $2)
         AND ($3::text IS NULL OR concat_ws(' ', actor_name, action, target_name, ip) ILIKE $3)
       ORDER BY id DESC LIMIT $4`,
      [query.before ?? null, query.outcome ?? null, contains(query.search), query.limit],
    );
    return page(rows, query.limit);
  }

  async verify(): Promise<{ entries: number; brokenAt: number | null }> {
    const { rows } = await this.#db.query<{ entries: number; brokenAt: number | null }>(
      'SELECT entries::int, broken_at::int AS "brokenAt" FROM audit_verify()',
    );
    return rows[0] ?? { entries: 0, brokenAt: null };
  }
}

export async function listActivity(
  db: Db,
  query: { before?: number; limit: number; kind: string; search?: string; result?: string },
): Promise<Page<ActivityEntry>> {
  const { rows } = await db.query<ActivityEntry>(
    `SELECT id::int, at, kind, type, username, user_id AS "userId", client_id AS "clientId", ip, error, detail
     FROM activity
     WHERE kind = $1
       AND ($2::bigint IS NULL OR id < $2)
       AND ($3::text IS NULL OR (error IS NOT NULL) = ($3 = 'error'))
       AND ($4::text IS NULL OR concat_ws(' ', username, type, client_id, ip, error) ILIKE $4)
     ORDER BY id DESC LIMIT $5`,
    [query.kind, query.before ?? null, query.result ?? null, contains(query.search), query.limit],
  );
  return page(rows, query.limit);
}

/** Substring pattern with LIKE wildcards in the user's text escaped. */
function contains(text: string | undefined): string | null {
  return text ? `%${text.replace(/[\\%_]/g, '\\$&')}%` : null;
}

function page<T extends { id: number }>(items: T[], limit: number): Page<T> {
  return { items, next: items.length === limit ? (items.at(-1)?.id ?? null) : null };
}
