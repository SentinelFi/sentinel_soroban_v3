import postgres from "postgres";

/**
 * Governance DB connection — Supabase Postgres over the Supavisor
 * TRANSACTION-mode pooler (port 6543). Serverless functions must go
 * through the pooler: direct connections would exhaust Postgres slots
 * under lambda fan-out, and the direct host is IPv6-only anyway.
 *
 * Transaction pooling constraints honored here:
 * - prepare: false (prepared statements don't survive pooled backends)
 * - max: 1 per lambda instance; concurrency comes from lambda scale-out
 *
 * GOVERNANCE_DB_URL example (password from Vercel env, never committed):
 *   postgresql://postgres.<ref>:<password>@aws-0-us-east-1.pooler.supabase.com:6543/postgres
 */

let sql: ReturnType<typeof postgres> | null = null;

export function getDb(): ReturnType<typeof postgres> {
  if (!sql) {
    const url = process.env.GOVERNANCE_DB_URL;
    if (!url) throw new Error("Missing required env var: GOVERNANCE_DB_URL");
    sql = postgres(url, {
      prepare: false,
      max: 1,
      idle_timeout: 20,
      connect_timeout: 10,
    });
  }
  return sql;
}

/**
 * Drop this instance's connection so the next `getDb()` opens a fresh one.
 *
 * `max: 1` means a statement that never returns (a lock queue, a pooler that
 * stopped forwarding, a socket that died while the lambda was frozen) wedges
 * every later query on the same warm instance behind it. Ending the client is
 * the only way out that does not depend on a cancel request getting through.
 */
export function resetDb(): void {
  const stale = sql;
  sql = null;
  if (stale) void stale.end({ timeout: 0 }).catch(() => {});
}

/** Raised by `withDbTimeout` when the work outlives its budget. */
export class DbTimeoutError extends Error {
  constructor(label: string, ms: number) {
    super(`DB ${label} exceeded ${ms}ms`);
    this.name = "DbTimeoutError";
  }
}

function envMs(name: string, fallback: number): number {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

/** Budget for a public READ. Above a healthy query by ~100x, below a visitor's patience. */
export const DB_READ_TIMEOUT_MS = envMs("DB_READ_TIMEOUT_MS", 5_000);

/**
 * Bound a block of DB work for the request path.
 *
 * postgres.js has a connect timeout but no query timeout, so a connected
 * client waits on a stuck statement until the function itself is killed —
 * minutes, during which the caller's browser shows nothing. Every public
 * endpoint already degrades when the DB THROWS (empty rows, chain-only
 * fields, in-memory rate limiting); this turns a hang into that same throw.
 *
 * On expiry the connection is reset (see `resetDb`) and `DbTimeoutError` is
 * raised. The abandoned work rejects when its connection goes away; nothing
 * awaits it. Use for reads and idempotent upserts only — after a timeout the
 * caller cannot know whether a write landed.
 */
export async function withDbTimeout<T>(
  work: () => Promise<T>,
  opts: { ms?: number; label?: string } = {},
): Promise<T> {
  const ms = opts.ms ?? DB_READ_TIMEOUT_MS;
  const pending = (async () => work())();
  pending.catch(() => {}); // the race's loser must not surface as an unhandled rejection
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      pending,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          resetDb();
          reject(new DbTimeoutError(opts.label ?? "query", ms));
        }, ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

const ensured = new Map<string, Promise<void>>();

/**
 * Run a table's self-create DDL at most once per lambda instance.
 *
 * DDL is not free to repeat: `alter table` queues for an ACCESS EXCLUSIVE lock
 * even when it changes nothing, so DDL on a hot path serializes every caller
 * and parks all of them behind any one slow holder. A failed attempt is
 * forgotten so the next call retries.
 */
export function ensureOnce(key: string, ddl: () => Promise<void>): Promise<void> {
  let p = ensured.get(key);
  if (!p) {
    p = ddl().catch((err) => {
      ensured.delete(key);
      throw err;
    });
    ensured.set(key, p);
  }
  return p;
}

/** Make the next `ensureOnce(key)` run its DDL again (e.g. the table vanished). */
export function forgetEnsured(key: string): void {
  ensured.delete(key);
}

/**
 * Enable row level security on a self-created table only when it is off.
 * Keeps the invariant that such a table is never left world-readable through
 * the Data API, without taking the exclusive lock on every cold start.
 */
export async function enableRlsIfOff(db: ReturnType<typeof postgres>, table: string): Promise<void> {
  const rows = (await db`
    select relrowsecurity from pg_class where oid = to_regclass(${`public.${table}`})
  `) as unknown as Array<{ relrowsecurity: boolean }>;
  if (rows[0]?.relrowsecurity === true) return;
  await db`alter table ${db(table)} enable row level security`;
}
