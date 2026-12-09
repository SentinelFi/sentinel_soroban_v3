/**
 * USDC trustline handling — hermetic unit suite (no network, no wallet).
 *
 * Pins what a mainnet payout depends on:
 *   - the reserve and limit arithmetic that decides whether a wallet can be
 *     paid, and whether it can afford to fix that itself;
 *   - that an unknown answer never blocks a user;
 *   - the decoding of the two ledger entries the answer is read from;
 *   - the one transaction the app builds (a plain change-trust, nothing else);
 *   - the build rules: a mainnet build must name the asset's issuer, and the
 *     issuer must be the one the asset contract address belongs to.
 *
 * Covers src/lib/trustline.ts, src/lib/trustlineChain.ts and the asset rules
 * in api/_lib/network_rules.ts.
 *
 * Run: npm run test:trustline   (from dapp/)
 */
import {
  Account,
  Asset,
  Keypair,
  Networks,
  StrKey,
  TransactionBuilder,
  type rpc,
  xdr,
} from "@stellar/stellar-sdk";
import {
  ADD_TRUSTLINE_COST_STROOPS,
  NEW_ACCOUNT_COST_STROOPS,
  type AccountView,
  type TrustlineView,
  canAddTrustline,
  formatXlm,
  spendableXlm,
  trustlineBlock,
  trustlineStatus,
} from "../../src/lib/trustline";
import {
  accountViewOf,
  buildAddTrustlineXdr,
  isClassicAccount,
  readTrustlineStatus,
  submitSignedXdr,
  trustlineViewOf,
} from "../../src/lib/trustlineChain";
import {
  CANONICAL_PASSPHRASE,
  type Env,
  assetProblems,
  frontendBuildProblems,
} from "../../api/_lib/network_rules";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail?: string): void {
  if (ok) passed++;
  else failed++;
  console.log(`  ${ok ? "✓" : "✗"} ${name}${!ok && detail ? ` — ${detail}` : ""}`);
}
const mentions = (problems: string[], text: string) => problems.some((p) => p.includes(text));

const XLM = 10_000_000n;
const MAX_LIMIT = 9_223_372_036_854_775_807n;

/** Circle's USDC on the public network, and its well-known asset contract. */
const CIRCLE_ISSUER = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";
const CIRCLE_SAC = "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75";

const account = (over: Partial<AccountView> = {}): AccountView => ({
  xlm: 10n * XLM,
  subentries: 0,
  numSponsoring: 0,
  numSponsored: 0,
  xlmSellingLiabilities: 0n,
  ...over,
});
const line = (over: Partial<TrustlineView> = {}): TrustlineView => ({
  balance: 0n,
  limit: MAX_LIMIT,
  buyingLiabilities: 0n,
  authorized: true,
  ...over,
});

// ── XDR builders ────────────────────────────────────────────────────────

const int64 = (v: bigint) => xdr.Int64.fromString(v.toString());
const liabilities = (buying: bigint, selling: bigint) =>
  new xdr.Liabilities({ buying: int64(buying), selling: int64(selling) });

function accountEntry(
  address: string,
  o: { xlm: bigint; subentries: number; selling?: bigint; sponsoring?: number; sponsored?: number; ext: 0 | 1 | 2 },
): xdr.AccountEntry {
  let ext = new xdr.AccountEntryExt(0);
  if (o.ext >= 1) {
    let ext1 = new xdr.AccountEntryExtensionV1Ext(0);
    if (o.ext === 2) {
      ext1 = new xdr.AccountEntryExtensionV1Ext(
        2,
        new xdr.AccountEntryExtensionV2({
          numSponsored: o.sponsored ?? 0,
          numSponsoring: o.sponsoring ?? 0,
          signerSponsoringIDs: [],
          ext: new xdr.AccountEntryExtensionV2Ext(0),
        }),
      );
    }
    ext = new xdr.AccountEntryExt(
      1,
      new xdr.AccountEntryExtensionV1({ liabilities: liabilities(0n, o.selling ?? 0n), ext: ext1 }),
    );
  }
  return new xdr.AccountEntry({
    accountId: Keypair.fromPublicKey(address).xdrPublicKey(),
    balance: int64(o.xlm),
    seqNum: xdr.SequenceNumber.fromString("1"),
    numSubEntries: o.subentries,
    inflationDest: null,
    flags: 0,
    homeDomain: "",
    thresholds: Buffer.from([1, 0, 0, 0]),
    signers: [],
    ext,
  });
}

function trustlineEntry(
  address: string,
  asset: Asset,
  o: { balance: bigint; limit: bigint; flags: number; buying?: bigint },
): xdr.TrustLineEntry {
  return new xdr.TrustLineEntry({
    accountId: Keypair.fromPublicKey(address).xdrPublicKey(),
    asset: asset.toTrustLineXDRObject(),
    balance: int64(o.balance),
    limit: int64(o.limit),
    flags: o.flags,
    ext:
      o.buying === undefined
        ? new xdr.TrustLineEntryExt(0)
        : new xdr.TrustLineEntryExt(
            1,
            new xdr.TrustLineEntryV1({ liabilities: liabilities(o.buying, 0n), ext: new xdr.TrustLineEntryV1Ext(0) }),
          ),
  });
}

/** A stand-in RPC server answering from canned ledger entries. */
function fakeServer(entries: xdr.LedgerEntryData[], spy?: { keys?: xdr.LedgerKey[] }): rpc.Server {
  return {
    getLedgerEntries: (...keys: xdr.LedgerKey[]) => {
      if (spy) spy.keys = keys;
      return Promise.resolve({ entries: entries.map((val) => ({ val })), latestLedger: 1 });
    },
  } as unknown as rpc.Server;
}

async function main(): Promise<void> {
  console.log("\n── reserve arithmetic ───────────────────────────────────");
  check("fresh account with 10 XLM: 9 spendable (2 base reserves held back)", spendableXlm(account()) === 9n * XLM);
  check("each subentry holds back another 0.5 XLM", spendableXlm(account({ subentries: 4 })) === 7n * XLM);
  check("reserves sponsored FOR the account are not held back", spendableXlm(account({ subentries: 4, numSponsored: 4 })) === 9n * XLM);
  check("reserves the account sponsors for others are held back", spendableXlm(account({ numSponsoring: 2 })) === 8n * XLM);
  check("XLM in open sell offers is not spendable", spendableXlm(account({ xlmSellingLiabilities: 3n * XLM })) === 6n * XLM);
  check("never negative", spendableXlm(account({ xlm: XLM / 2n })) === 0n);

  console.log("\n── wallet standing ──────────────────────────────────────");
  const unfunded = trustlineStatus(null, null);
  check("no account entry: unfunded, needs 1.51 XLM", unfunded.kind === "unfunded" && unfunded.xlmNeeded === NEW_ACCOUNT_COST_STROOPS && formatXlm(NEW_ACCOUNT_COST_STROOPS) === "1.51");

  const missing = trustlineStatus(account(), null);
  check("account, no trustline, plenty of XLM: missing and fixable now", missing.kind === "missing" && missing.xlmShort === 0n && canAddTrustline(missing));

  // Exactly the minimum balance: nothing spendable, so the reserve + fee is short.
  const broke = trustlineStatus(account({ xlm: 1n * XLM }), null);
  check("account at its minimum balance: missing, short by the full cost", broke.kind === "missing" && broke.xlmShort === ADD_TRUSTLINE_COST_STROOPS && !canAddTrustline(broke));

  const nearly = trustlineStatus(account({ xlm: 1n * XLM + 5_000_000n }), null);
  check("reserve covered but not the fee buffer: still short, by the buffer", nearly.kind === "missing" && nearly.xlmShort === 100_000n && !canAddTrustline(nearly));

  const exact = trustlineStatus(account({ xlm: 1n * XLM + ADD_TRUSTLINE_COST_STROOPS }), null);
  check("exactly reserve + fee buffer spendable: fixable", canAddTrustline(exact));

  const ready = trustlineStatus(account(), line({ balance: 5n * XLM }));
  check("authorized trustline: ready, headroom = limit − balance", ready.kind === "ready" && ready.headroom === MAX_LIMIT - 5n * XLM);
  const tight = trustlineStatus(account(), line({ balance: 90n * XLM, limit: 100n * XLM, buyingLiabilities: 4n * XLM }));
  check("headroom also subtracts open buy offers", tight.kind === "ready" && tight.headroom === 6n * XLM);
  const over = trustlineStatus(account(), line({ balance: 100n * XLM, limit: 50n * XLM }));
  check("limit lowered below the balance: headroom 0, not negative", over.kind === "ready" && over.headroom === 0n);
  check("unauthorized trustline: unauthorized", trustlineStatus(account(), line({ authorized: false })).kind === "unauthorized");

  console.log("\n── what blocks an action ────────────────────────────────");
  check("unknown standing (loading / read failed) never blocks", trustlineBlock(undefined) === null && trustlineBlock(undefined, 100n * XLM) === null);
  check("contract-only token never blocks", trustlineBlock({ kind: "not-required" }, 100n * XLM) === null);
  check("missing trustline blocks", trustlineBlock(missing) === "missing");
  check("unfunded account blocks", trustlineBlock(unfunded) === "unfunded");
  check("unauthorized trustline blocks", trustlineBlock({ kind: "unauthorized" }) === "unauthorized");
  check("ready trustline: paying out of the wallet is not blocked", trustlineBlock(tight) === null);
  check("ready trustline: a payoff within the headroom is not blocked", trustlineBlock(tight, 6n * XLM) === null);
  check("ready trustline: a payoff past the limit is blocked as 'limit'", trustlineBlock(tight, 6n * XLM + 1n) === "limit");
  check("only a missing, affordable trustline offers the one-click fix", !canAddTrustline(undefined) && !canAddTrustline(unfunded) && !canAddTrustline(ready) && !canAddTrustline({ kind: "unauthorized" }));

  console.log("\n── XLM figures in prose ─────────────────────────────────");
  check("whole amounts have no decimals", formatXlm(2n * XLM) === "2");
  check("0.5 XLM", formatXlm(5_000_000n) === "0.5");
  check("0.51 XLM", formatXlm(5_100_000n) === "0.51");
  check("rounds UP, so topping up by the figure is always enough", formatXlm(1n) === "0.01" && formatXlm(5_000_001n) === "0.51");

  console.log("\n── ledger entry decoding ────────────────────────────────");
  const holder = Keypair.random().publicKey();
  const usdc = new Asset("USDC", CIRCLE_ISSUER);

  const v0 = accountViewOf(accountEntry(holder, { xlm: 7n * XLM, subentries: 3, ext: 0 }));
  check("account, no extension: balance and subentries read, the rest zero", v0.xlm === 7n * XLM && v0.subentries === 3 && v0.numSponsoring === 0 && v0.numSponsored === 0 && v0.xlmSellingLiabilities === 0n);
  const v1 = accountViewOf(accountEntry(holder, { xlm: 7n * XLM, subentries: 3, selling: 2n * XLM, ext: 1 }));
  check("account, v1 extension: selling liabilities read", v1.xlmSellingLiabilities === 2n * XLM && v1.numSponsoring === 0);
  const v2 = accountViewOf(accountEntry(holder, { xlm: 7n * XLM, subentries: 3, selling: XLM, sponsoring: 5, sponsored: 2, ext: 2 }));
  check("account, v2 extension: sponsorship counts read", v2.numSponsoring === 5 && v2.numSponsored === 2 && v2.xlmSellingLiabilities === XLM);

  const t0 = trustlineViewOf(trustlineEntry(holder, usdc, { balance: 12n * XLM, limit: MAX_LIMIT, flags: 1 }));
  check("trustline, no extension: balance, limit, authorized", t0.balance === 12n * XLM && t0.limit === MAX_LIMIT && t0.authorized && t0.buyingLiabilities === 0n);
  const t1 = trustlineViewOf(trustlineEntry(holder, usdc, { balance: 0n, limit: 50n * XLM, flags: 1, buying: 3n * XLM }));
  check("trustline, v1 extension: buying liabilities read", t1.buyingLiabilities === 3n * XLM);
  check("trustline with no flags: not authorized", !trustlineViewOf(trustlineEntry(holder, usdc, { balance: 0n, limit: MAX_LIMIT, flags: 0 })).authorized);
  check(
    "'may keep offers open' alone is not authorized to receive",
    !trustlineViewOf(trustlineEntry(holder, usdc, { balance: 0n, limit: MAX_LIMIT, flags: 2 })).authorized,
  );
  check("clawback-enabled but authorized trustline: authorized", trustlineViewOf(trustlineEntry(holder, usdc, { balance: 0n, limit: MAX_LIMIT, flags: 1 | 4 })).authorized);

  console.log("\n── reading a wallet's standing over RPC ─────────────────");
  const acct = xdr.LedgerEntryData.account(accountEntry(holder, { xlm: 10n * XLM, subentries: 1, ext: 0 }));
  const tl = xdr.LedgerEntryData.trustline(trustlineEntry(holder, usdc, { balance: XLM, limit: MAX_LIMIT, flags: 1 }));

  const spy: { keys?: xdr.LedgerKey[] } = {};
  const both = await readTrustlineStatus(fakeServer([acct, tl], spy), usdc, holder);
  check("both entries present: ready", both.kind === "ready");
  check(
    "one request asks for exactly the account and its trustline to this asset",
    spy.keys?.length === 2 &&
      spy.keys[0].switch().name === "account" &&
      spy.keys[1].switch().name === "trustline" &&
      StrKey.encodeEd25519PublicKey(spy.keys[1].trustLine().accountId().ed25519()) === holder &&
      spy.keys[1].trustLine().asset().toXDR("base64") === usdc.toTrustLineXDRObject().toXDR("base64"),
  );
  check("entries returned in the other order: same answer", (await readTrustlineStatus(fakeServer([tl, acct]), usdc, holder)).kind === "ready");
  check("account only: missing", (await readTrustlineStatus(fakeServer([acct]), usdc, holder)).kind === "missing");
  check("neither entry: unfunded", (await readTrustlineStatus(fakeServer([]), usdc, holder)).kind === "unfunded");

  let contractCalls = 0;
  const neverCalled = { getLedgerEntries: () => { contractCalls++; return Promise.reject(new Error("no")); } } as unknown as rpc.Server;
  const contractAddr = StrKey.encodeContract(Keypair.random().rawPublicKey());
  check("a contract address needs no trustline, and no request is made", (await readTrustlineStatus(neverCalled, usdc, contractAddr)).kind === "not-required" && contractCalls === 0);
  check("isClassicAccount: G… yes, C… no", isClassicAccount(holder) && !isClassicAccount(contractAddr));

  let threw = false;
  try {
    await readTrustlineStatus({ getLedgerEntries: () => Promise.reject(new Error("rpc down")) } as unknown as rpc.Server, usdc, holder);
  } catch {
    threw = true;
  }
  check("an RPC failure surfaces as an error (the caller decides: do not block)", threw);

  console.log("\n── the add-trustline transaction ────────────────────────");
  const signer = Keypair.random();
  const source = { getAccount: (a: string) => Promise.resolve(new Account(a, "41")) } as unknown as rpc.Server;
  const unsignedXdr = await buildAddTrustlineXdr(source, usdc, signer.publicKey(), Networks.PUBLIC);
  const built = TransactionBuilder.fromXDR(unsignedXdr, Networks.PUBLIC);
  const ops = "operations" in built ? built.operations : [];
  const op = ops[0];
  check("exactly one operation, a change-trust", ops.length === 1 && op.type === "changeTrust");
  check(
    "it trusts the configured asset and nothing else",
    op.type === "changeTrust" && op.line instanceof Asset && op.line.getCode() === "USDC" && op.line.getIssuer() === CIRCLE_ISSUER,
  );
  check("the limit is the maximum (nothing for a payout to bounce off)", op.type === "changeTrust" && op.limit === "922337203685.4775807");
  check("the source is the connected wallet; no per-operation source override", "source" in built && built.source === signer.publicKey() && op.source === undefined);
  check("it uses the next sequence number", "sequence" in built && built.sequence === "42");
  check("it expires (bounded time)", "timeBounds" in built && Number(built.timeBounds?.maxTime) > 0);
  check("it is unsigned until the wallet signs", built.signatures.length === 0);
  check("modest fee: at most 0.0001 XLM", Number(built.fee) <= 1000);

  built.sign(signer);
  const signedXdr = built.toXDR();
  const hash = built.hash().toString("hex");
  const sendOk = { status: "PENDING", hash };
  const okServer = {
    sendTransaction: () => Promise.resolve(sendOk),
    pollTransaction: () => Promise.resolve({ status: "SUCCESS" }),
  } as unknown as rpc.Server;
  check("submitted and confirmed: resolves with the transaction hash", (await submitSignedXdr(okServer, signedXdr, Networks.PUBLIC)) === hash);

  const outcome = async (server: unknown): Promise<string> => {
    try {
      await submitSignedXdr(server as rpc.Server, signedXdr, Networks.PUBLIC);
      return "resolved";
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    }
  };
  const underfunded = {
    sendTransaction: () =>
      Promise.resolve({
        status: "ERROR",
        hash,
        errorResult: new xdr.TransactionResult({
          feeCharged: int64(0n),
          result: xdr.TransactionResultResult.txInsufficientBalance(),
          ext: new xdr.TransactionResultExt(0),
        }),
      }),
  };
  check("refused for lack of XLM: says so in plain words", (await outcome(underfunded)).includes("Not enough XLM"));
  check("refused for another reason: rejects", (await outcome({ sendTransaction: () => Promise.resolve({ status: "TRY_AGAIN_LATER", hash }) })).includes("refused"));
  check(
    "accepted but failed on the network: rejects",
    (await outcome({ sendTransaction: () => Promise.resolve(sendOk), pollTransaction: () => Promise.resolve({ status: "FAILED" }) })).includes("failed"),
  );
  check(
    "never confirmed: rejects, and warns it may still have gone through",
    (await outcome({ sendTransaction: () => Promise.resolve(sendOk), pollTransaction: () => Promise.resolve({ status: "NOT_FOUND" }) })).includes("timed out"),
  );

  console.log("\n── build rules for the asset ────────────────────────────");
  const sacIdOf = (code: string, issuer: string, passphrase: string) => new Asset(code, issuer).contractId(passphrase);
  check("Circle USDC derives to its known asset contract on the public network", sacIdOf("USDC", CIRCLE_ISSUER, Networks.PUBLIC) === CIRCLE_SAC);
  check("the same asset has a different contract on testnet", sacIdOf("USDC", CIRCLE_ISSUER, Networks.TESTNET) !== CIRCLE_SAC);

  const MAINNET: Env = {
    PUBLIC_STELLAR_NETWORK: "PUBLIC",
    PUBLIC_STELLAR_NETWORK_PASSPHRASE: CANONICAL_PASSPHRASE.PUBLIC,
    PUBLIC_MOCK_USDC_ID: CIRCLE_SAC,
    PUBLIC_USDC_ISSUER: CIRCLE_ISSUER,
  };
  check("mainnet, issuer and contract agree: no problems", assetProblems(MAINNET, "PUBLIC", sacIdOf).length === 0, assetProblems(MAINNET, "PUBLIC", sacIdOf).join(" | "));
  check("mainnet with no issuer: refused", mentions(assetProblems({ ...MAINNET, PUBLIC_USDC_ISSUER: undefined }, "PUBLIC", sacIdOf), "PUBLIC_USDC_ISSUER is not set"));
  check("testnet with no issuer: allowed (contract-only token)", assetProblems({}, "TESTNET", sacIdOf).length === 0);

  const otherIssuer = Keypair.random().publicKey();
  const wrongIssuer = assetProblems({ ...MAINNET, PUBLIC_USDC_ISSUER: otherIssuer }, "PUBLIC", sacIdOf);
  check("issuer that is not the contract's issuer: refused", mentions(wrongIssuer, "describe different assets"));
  check("…and the message echoes neither value", !wrongIssuer.join(" ").includes(otherIssuer) && !wrongIssuer.join(" ").includes(CIRCLE_SAC));
  check("right issuer, wrong asset code: refused", mentions(assetProblems({ ...MAINNET, PUBLIC_USDC_CODE: "EURC" }, "PUBLIC", sacIdOf), "describe different assets"));
  check(
    "mainnet issuer with the testnet passphrase: refused (different network, different contract)",
    mentions(assetProblems({ ...MAINNET, PUBLIC_STELLAR_NETWORK_PASSPHRASE: CANONICAL_PASSPHRASE.TESTNET }, "PUBLIC", sacIdOf), "describe different assets"),
  );
  check("issuer that is not an account address: refused", mentions(assetProblems({ ...MAINNET, PUBLIC_USDC_ISSUER: CIRCLE_SAC }, "PUBLIC", sacIdOf), "is not an account address"));
  check("issuer with a bad checksum: refused", mentions(assetProblems({ ...MAINNET, PUBLIC_USDC_ISSUER: `${CIRCLE_ISSUER.slice(0, -1)}A` }, "PUBLIC", sacIdOf), "PUBLIC_USDC_ISSUER"));
  check("malformed asset code: refused", mentions(assetProblems({ ...MAINNET, PUBLIC_USDC_CODE: "US DC" }, "PUBLIC", sacIdOf), "PUBLIC_USDC_CODE is not a valid asset code"));
  check("asset code without an issuer: refused", mentions(assetProblems({ PUBLIC_USDC_CODE: "USDC" }, "TESTNET", sacIdOf), "PUBLIC_USDC_CODE is set but PUBLIC_USDC_ISSUER is not"));
  check(
    "testnet: issuer named but the asset contract left to the bundled faucet token: refused",
    mentions(assetProblems({ PUBLIC_USDC_ISSUER: CIRCLE_ISSUER }, "TESTNET", sacIdOf), "set both, or neither"),
  );

  // Through the real entry point vite.config.ts calls.
  const fresh = () => StrKey.encodeContract(Keypair.random().rawPublicKey());
  const BUILD: Env = {
    ...MAINNET,
    PUBLIC_STELLAR_RPC_URL: "https://rpc.provider.example",
    PUBLIC_ORACLE_AGGREGATOR_ID: fresh(),
    PUBLIC_CONTROLLER_ID: fresh(),
    PUBLIC_RISK_VAULT_ID: fresh(),
    PUBLIC_GOVERNANCE_ID: fresh(),
    PUBLIC_FLIGHT_POOL_MANAGER_ID: fresh(),
  };
  const opts = { deployed: true, testnetContractIds: [], sacIdOf };
  check("complete mainnet build with real USDC: accepted", frontendBuildProblems(BUILD, opts).length === 0, frontendBuildProblems(BUILD, opts).join(" | "));
  check("mainnet build without the issuer: refused", mentions(frontendBuildProblems({ ...BUILD, PUBLIC_USDC_ISSUER: undefined }, opts), "PUBLIC_USDC_ISSUER is not set"));
  check(
    "mainnet build pointing the asset at some other contract: refused",
    mentions(frontendBuildProblems({ ...BUILD, PUBLIC_MOCK_USDC_ID: fresh() }, opts), "describe different assets"),
  );

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
