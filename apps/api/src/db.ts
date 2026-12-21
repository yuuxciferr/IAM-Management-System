import pg from 'pg';
import { type Config, secret } from './config.ts';

export type Db = pg.Pool;

export function connect(config: Config): Db {
  return new pg.Pool({
    ...config.database,
    user: 'iam_app',
    password: secret('iam_app_db_password'),
    max: 10,
    connectionTimeoutMillis: 5000,
    statement_timeout: 10_000,
  });
}

export async function transaction<T>(db: Db, work: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}
