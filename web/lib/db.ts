import path from "node:path";
import { config } from "dotenv";
import { Pool, types } from "pg";

// The dashboard shares the workers' .env one folder up.
config({ path: path.resolve(process.cwd(), "../.env") });

// Return numeric/bigint as JS numbers and dates as plain YYYY-MM-DD strings.
types.setTypeParser(1700, (v) => (v === null ? null : Number(v)));
types.setTypeParser(20, (v) => (v === null ? null : Number(v)));
types.setTypeParser(1082, (v) => v);

const globalForPool = globalThis as unknown as { pool?: Pool };

function makePool() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is missing from ../.env");
  const isLocal = /localhost|127\.0\.0\.1|host=\//.test(url);
  return new Pool({
    connectionString: url,
    max: 5,
    ssl: isLocal ? undefined : { rejectUnauthorized: false },
  });
}

function pool() {
  globalForPool.pool ??= makePool();
  return globalForPool.pool;
}

export async function q<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  const res = await pool().query(sql, params);
  return res.rows as T[];
}
