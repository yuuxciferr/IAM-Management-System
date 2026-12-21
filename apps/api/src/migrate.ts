import pg from 'pg';
import { loadConfig, secret } from './config.ts';
import { MIGRATIONS } from './migrations.ts';

const config = loadConfig();
const client = new pg.Client({
  ...config.database,
  user: 'iam_owner',
  password: secret('iam_owner_db_password'),
});
await client.connect();
try {
  await client.query('SELECT pg_advisory_lock(7200)');
  await client.query(`CREATE TABLE IF NOT EXISTS schema_migration (
    id integer PRIMARY KEY, name text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())`);
  const { rows } = await client.query<{ id: number }>('SELECT id FROM schema_migration');
  const applied = new Set(rows.map((r) => r.id));
  for (const migration of MIGRATIONS.filter((m) => !applied.has(m.id))) {
    await client.query('BEGIN');
    try {
      await client.query(migration.sql);
      await client.query('INSERT INTO schema_migration (id, name) VALUES ($1, $2)', [
        migration.id,
        migration.name,
      ]);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    }
    console.log(
      JSON.stringify({ level: 'info', component: 'migrate', message: `applied ${migration.name}` }),
    );
  }
} finally {
  await client.end();
}
