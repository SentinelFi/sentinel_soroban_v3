import type { VercelRequest } from "@vercel/node";
import { enableRlsIfOff, ensureOnce, forgetEnsured, getDb, withDbTimeout } from "./governance/db.js";

/**
 * Fixed-window rate limiting for the public, unauthenticated endpoints
 * (OCA-M02). The sale-auth gate is deliberately open — but each novel
 * (flight, date) probe can cost a billed AeroAPI call plus oracle-signed
 * chain writes, so an anonymous caller walking the flight × date space
 * must be throttled.
 *
 * Two layers, both fixed one-minute windows:
 *   - DB-backed per-key counter (atomic conditional upsert — the same
 *     pooler-safe pattern as the gov_disable_slots budget) → holds across
 *     serverless instances;
 *   - in-memory per-instance counter → free fallback when the DB is
 *     absent (the endpoints stay DB-optional) or unreachable.
 *
 * Fail-open on DB errors by design: a DB blip must not close the public
 * storefront; the in-memory layer still bounds a single hot instance.
 *
 * The same goes for a DB that is merely SLOW. This runs in front of every
 * public endpoint, so the counter gets a short budget and the request goes
 * ahead on the in-memory layer when it is spent — a throttle that can stall
 * the thing it protects is worse than no throttle.
 */

const WINDOW_SECS = 60;

const memory = new Map<string, { windowStart: number; count: number }>();

function memoryAllow(bucket: string, limit: number, nowSecs: number): boolean {
  const windowStart = nowSecs - (nowSecs % WINDOW_SECS);
  // Opportunistic prune so the map never grows past one window of keys.
  if (memory.size > 10_000) {
    for (const [k, v] of memory) if (v.windowStart !== windowStart) memory.delete(k);
  }
  const entry = memory.get(bucket);
  if (!entry || entry.windowStart !== windowStart) {
    memory.set(bucket, { windowStart, count: 1 });
    return true;
  }
  entry.count += 1;
  return entry.count <= limit;
}

/** Budget for the DB counter, cold start included. Past it, fail open. */
const DB_BUDGET_MS = 2_500;
const TABLE = "api_rate_limits";
const PRUNE_EVERY_MS = 60_000;
let lastPrune = 0;

async function dbAllow(bucket: string, limit: number): Promise<boolean | null> {
  if (!process.env.GOVERNANCE_DB_URL) return null;
  try {
    return await withDbTimeout(
      async () => {
        const sql = getDb();
        // Once per instance, never per request: this used to run
        // `alter table … enable row level security` on EVERY public call,
        // which queues for an ACCESS EXCLUSIVE lock each time. One slow
        // holder then parked every public endpoint behind it while the
        // crons, which never touch this table, carried on (2026-12-08).
        await ensureOnce(TABLE, async () => {
          await sql`
            create table if not exists api_rate_limits (
              bucket text not null,
              window_start timestamptz not null,
              count int not null,
              primary key (bucket, window_start)
            )
          `;
          await enableRlsIfOff(sql, TABLE);
        });
        // Housekeeping, not correctness — a stale window is never read again.
        const now = Date.now();
        if (now - lastPrune > PRUNE_EVERY_MS) {
          lastPrune = now;
          await sql`delete from api_rate_limits where window_start < now() - interval '1 hour'`;
        }
        const rows = (await sql`
          insert into api_rate_limits (bucket, window_start, count)
          values (${bucket}, date_trunc('minute', now()), 1)
          on conflict (bucket, window_start) do update
            set count = api_rate_limits.count + 1
            where api_rate_limits.count < ${limit}
          returning count
        `) as unknown as unknown[];
        return rows.length > 0;
      },
      { ms: DB_BUDGET_MS, label: "rate-limit" },
    );
  } catch (err) {
    forgetEnsured(TABLE); // if the table went away, the next call recreates it
    console.warn(`[rate-limit] DB counter failed (${err}) — in-memory layer only.`);
    return null;
  }
}

/**
 * Best-effort caller identity for rate-limit buckets: first hop of
 * x-forwarded-for (set by Vercel).
 *
 * IPv6 callers are collapsed to their /64 ("2001:db8:1:2::/64") — that's
 * one subscriber allocation, and per-address buckets would hand every v6
 * caller 2^64 free identities. IPv4 (including v4-mapped "::ffff:1.2.3.4")
 * stays per-address.
 */
export function clientIp(req: VercelRequest): string {
  const fwd = req.headers["x-forwarded-for"];
  const first = (Array.isArray(fwd) ? fwd[0] : fwd)?.split(",")[0]?.trim();
  const ip = first || req.socket?.remoteAddress || "unknown";
  if (!ip.includes(":") || ip.includes(".")) return ip; // v4 / v4-mapped
  // Expand "::" so the first four hextets are the real upper 64 bits.
  const [head = "", tail = ""] = ip.split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const zeros = Array<string>(Math.max(0, 8 - left.length - right.length)).fill("0");
  return `${[...left, ...zeros, ...right].slice(0, 4).join(":")}::/64`;
}

/**
 * True when the caller is within `limit` requests for the current
 * one-minute window of `scope:id`. Callers should reply 429 on false.
 */
export async function allowRequest(scope: string, id: string, limit: number): Promise<boolean> {
  const bucket = `${scope}:${id}`;
  const inMemory = memoryAllow(bucket, limit, Math.floor(Date.now() / 1000));
  const inDb = await dbAllow(bucket, limit);
  return inDb === null ? inMemory : inDb && inMemory;
}
