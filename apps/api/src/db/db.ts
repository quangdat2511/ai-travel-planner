// The part of a SQL client that the repositories and the migrations use.
// pg fits it in production (postgres.ts), and PGlite fits it in the tests.

export interface SqlClient {
  /** Runs one statement with the parameters $1, $2 and so on, and returns its rows. */
  query<Row extends object = Record<string, unknown>>(
    text: string,
    params?: readonly unknown[],
  ): Promise<Row[]>;
  /** Runs one or more statements without parameters, such as a migration script. */
  exec(sql: string): Promise<void>;
}

export interface Db extends SqlClient {
  /** Runs `fn` in one transaction. If `fn` throws, nothing of it stays. */
  transaction<T>(fn: (tx: SqlClient) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}
