import { readdir, readFile } from "node:fs/promises";

import pg from "pg";

import { config } from "./config.ts";
import { log } from "./log.ts";

/** The pool, or one connection of it inside a transaction. */
export type Db = Pick<pg.Pool, "query">;

export const pool = new pg.Pool({ connectionString: config.databaseUrl });
// An idle connection Postgres closes: the pool opens another at the next query.
pool.on("error", (error) => log.warn("[db] connection lost", { reason: error.message }));

export async function transaction<T>(work: (db: Db) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  let broken: Error | undefined;
  try {
    await client.query("begin");
    const result = await work(client);
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback").catch((failure: Error) => (broken = failure));
    throw error;
  } finally {
    client.release(broken);
  }
}

const MIGRATIONS = new URL("../migrations/", import.meta.url);

/** Applies the migration files not applied yet, in order, all or none. */
export async function migrate(): Promise<void> {
  const files = (await readdir(MIGRATIONS)).filter((name) => name.endsWith(".sql")).sort();
  await transaction(async (db) => {
    await db.query("select pg_advisory_xact_lock(727274)");
    await db.query(
      "create table if not exists migration (name text primary key, applied_at timestamptz not null default now())",
    );
    const { rows } = await db.query<{ name: string }>("select name from migration");
    const applied = new Set(rows.map((row) => row.name));
    for (const name of files.filter((file) => !applied.has(file))) {
      await db.query(await readFile(new URL(name, MIGRATIONS), "utf8"));
      await db.query("insert into migration (name) values ($1)", [name]);
      log.info(`[db] applied ${name}`);
    }
  });
}
