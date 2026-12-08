/**
 * Region block — hermetic unit suite (no network, no DB).
 *
 * Pins three things: which locations are refused, that an unknown location
 * is not, and that the purchase endpoint refuses a blocked caller before it
 * touches the rate limiter, the flight-data provider or the chain.
 *
 * Covers api/_lib/geo_rules.ts, api/_lib/geo.ts, api/geo.ts and the gate at
 * the top of api/sale-auth/request.ts.
 *
 * Run: npm run test:geo   (from dapp/)
 */
import type { VercelRequest, VercelResponse } from "@vercel/node";
import geoHandler from "../../api/geo";
import saleAuthHandler from "../../api/sale-auth/request";
import { REGION_BLOCKED_MESSAGE, isBlockedRequest } from "../../api/_lib/geo";
import { BLOCKED_COUNTRIES, BLOCKED_REGIONS, isBlockedLocation } from "../../api/_lib/geo_rules";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean): void {
  if (ok) passed++;
  else failed++;
  console.log(`  ${ok ? "✓" : "✗"} ${name}`);
}

function request(method: string, headers: Record<string, string | string[]> = {}, body: unknown = undefined): VercelRequest {
  return { method, headers, body, query: {}, socket: {} } as unknown as VercelRequest;
}

interface Captured {
  status: number;
  body: unknown;
  headers: Record<string, string>;
}
function response(): { res: VercelResponse; out: Captured } {
  const out: Captured = { status: 0, body: undefined, headers: {} };
  const res = {
    setHeader(name: string, value: string) {
      out.headers[name.toLowerCase()] = value;
      return res;
    },
    status(code: number) {
      out.status = code;
      return res;
    },
    json(body: unknown) {
      out.body = body;
      return res;
    },
  };
  return { res: res as unknown as VercelResponse, out };
}

const from = (country: string, region?: string) =>
  request("GET", { "x-vercel-ip-country": country, ...(region ? { "x-vercel-ip-country-region": region } : {}) });

async function main(): Promise<void> {
  console.log("\n── which locations are refused ──────────────────────────");
  for (const c of BLOCKED_COUNTRIES) check(`${c}: blocked`, isBlockedLocation(c, undefined));
  check("lower case and padding are normalised", isBlockedLocation(" ir ", undefined));
  for (const r of BLOCKED_REGIONS.UA ?? []) check(`UA region ${r}: blocked`, isBlockedLocation("UA", r));
  check("full subdivision code (UA-43) is accepted", isBlockedLocation("UA", "UA-43"));
  check("rest of Ukraine: allowed", !isBlockedLocation("UA", "30") && !isBlockedLocation("UA", undefined));
  check("a listed region number in another country: allowed", !isBlockedLocation("DE", "43") && !isBlockedLocation("US", "14"));
  for (const c of ["US", "GB", "DE", "FR", "JP", "BR", "RU", "CN"]) check(`${c}: allowed`, !isBlockedLocation(c, undefined));

  console.log("\n── unknown location ─────────────────────────────────────");
  check("no country (local / test run): allowed", !isBlockedLocation(undefined, undefined) && !isBlockedLocation("", "43"));
  check("request with no location headers: allowed", !isBlockedRequest(request("GET")));
  check("header sent twice: first value is used", isBlockedRequest(request("GET", { "x-vercel-ip-country": ["KP", "US"] })));

  console.log("\n── GET /api/geo ─────────────────────────────────────────");
  {
    const { res, out } = response();
    geoHandler(from("US"), res);
    check("allowed visitor: 200 { allowed: true }", out.status === 200 && (out.body as { allowed: boolean }).allowed === true);
    check("never cacheable by a shared cache", out.headers["cache-control"] === "private, no-store");
  }
  {
    const { res, out } = response();
    geoHandler(from("IR"), res);
    check("blocked visitor: 200 { allowed: false }", out.status === 200 && (out.body as { allowed: boolean }).allowed === false);
    check("blocked answer is not cacheable either", out.headers["cache-control"] === "private, no-store");
    check("the answer names no country", JSON.stringify(out.body) === '{"allowed":false}');
  }
  {
    const { res, out } = response();
    geoHandler(from("UA", "43"), res);
    check("blocked region: { allowed: false }", (out.body as { allowed: boolean }).allowed === false);
  }
  {
    const { res, out } = response();
    geoHandler(request("POST"), res);
    check("POST: 405", out.status === 405);
  }

  console.log("\n── POST /api/sale-auth/request ──────────────────────────");
  {
    // No DB URL, no provider key, no RPC in this process: if the gate did not
    // return first, the handler would have to reach for one of them.
    const { res, out } = response();
    await saleAuthHandler(
      request("POST", { "x-vercel-ip-country": "KP" }, { flight_id: "AAL100", date: 1_800_000_000 - (1_800_000_000 % 86_400) }),
      res,
    );
    check("blocked caller: 451", out.status === 451);
    check("with the region message, and no authorization", (out.body as { error?: string; authorized?: boolean }).error === REGION_BLOCKED_MESSAGE && (out.body as { authorized?: boolean }).authorized === undefined);
  }
  {
    const { res, out } = response();
    await saleAuthHandler(request("GET", { "x-vercel-ip-country": "KP" }), res);
    check("method check still comes first (GET → 405)", out.status === 405);
  }

  console.log(`\n${passed}/${passed + failed} checks passed.`);
  process.exit(failed > 0 ? 1 : 0);
}

void main();
