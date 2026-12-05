import pg from 'pg';
import type { Db, SqlClient } from './db.js';

/** A pool of connections to the Postgres database at `url`. */
export function connectPostgres(url: string): Db {
  const pool = new pg.Pool({ connectionString: url, max: 5 });
  // A broken idle connection must not stop the server. The next query opens a new connection.
  pool.on('error', (error) => {
    console.error(`Postgres: an idle connection failed: ${error.message}`);
  });

  return {
    ...clientOf(pool),
    async transaction(fn) {
      const client = await pool.connect();
      let broken = false;
      try {
        await client.query('BEGIN');
        const result = await fn(clientOf(client));
        await client.query('COMMIT');
        return result;
      } catch (error) {
        try {
          await client.query('ROLLBACK');
        } catch {
          broken = true;
        }
        throw error;
      } finally {
        client.release(broken);
      }
    },
    close: () => pool.end(),
  };
}

function clientOf(target: pg.Pool | pg.PoolClient): SqlClient {
  return {
    async query<Row extends object = Record<string, unknown>>(
      text: string,
      params: readonly unknown[] = [],
    ): Promise<Row[]> {
      const result = await target.query(text, [...params]);
      return result.rows as Row[];
    },
    async exec(sql: string): Promise<void> {
      await target.query(sql);
    },
  };
}
