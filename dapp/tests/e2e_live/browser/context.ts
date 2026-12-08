/**
 * Per-actor Playwright contexts for the live-soak harness.
 *
 * Each actor gets an isolated BrowserContext whose init script seeds
 * `localStorage.e2eSecret` BEFORE any page script runs — src/util/e2eSigner.ts
 * picks it up (gated on PUBLIC_E2E_SIGNER=1, set by browser/server.ts) and
 * WalletProvider then presents the actor as a connected wallet.
 *
 * `wrongPassphrase` seeds `localStorage.e2eNetworkPassphrase` with the MAINNET
 * passphrase, deliberately tripping the network-mismatch banner (assertion F).
 */
import { chromium } from "playwright";
import type { Browser, BrowserContext, Page } from "playwright";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";

const MAINNET_PASSPHRASE = "Public Global Stellar Network ; September 2015";

export interface ActorContext {
  page: Page;
  context: BrowserContext;
  address: string;
  close(): Promise<void>;
}

export async function launchBrowser(headful?: boolean): Promise<Browser> {
  return chromium.launch({ headless: !headful });
}

export async function newActorContext(
  browser: Browser,
  uiUrl: string,
  actor: { secret: string; address: string },
  opts?: { wrongPassphrase?: boolean },
): Promise<ActorContext> {
  // ≥1024px (lg) viewport: the TopBar balance chip is display:none on
  // narrower breakpoints and the drivers read/watch it constantly.
  //
  // timezoneId is pinned: the drivers pick calendar cells by
  // `[data-day="${dateISO}"]` where dateISO is a UTC date, so an inherited
  // host zone makes results depend on where and when the soak is run — on a
  // UTC-negative host in the evening, dayOffset-1 candidates fail and the
  // frontend's local-vs-UTC date bug surfaces as an opaque harness error.
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    timezoneId: "UTC",
  });

  await context.addInitScript(
    (cfg: { secret: string; passphrase: string | null }) => {
      window.localStorage.setItem("e2eSecret", cfg.secret);
      if (cfg.passphrase) {
        window.localStorage.setItem("e2eNetworkPassphrase", cfg.passphrase);
      }
    },
    {
      secret: actor.secret,
      passphrase: opts?.wrongPassphrase ? MAINNET_PASSPHRASE : null,
    },
  );

  const page = await context.newPage();
  await dismissBlockingModals(page);
  await page.goto(uiUrl, { waitUntil: "load", timeout: 60_000 });
  // Best-effort settle: polling queries (refetchInterval) can keep the wire
  // warm, so a missed network-idle must not fail actor setup.
  await page.waitForLoadState("networkidle", { timeout: 20_000 }).catch(() => {});

  return {
    page,
    context,
    address: actor.address,
    close: () => context.close(),
  };
}

/**
 * The app has two full-page modals whose scrims swallow every click beneath
 * them, and each actor context starts with empty storage, so both come up:
 *
 *  - the first-visit agreement notice (`/` and `/earn`) — no Escape, no scrim
 *    dismissal, "Got it" is the only way through;
 *  - the alerts permission card, raised after a context's first successful
 *    transaction when notification permission is still undecided.
 *
 * Locator handlers run whenever either is in the way of an action, so the
 * drivers need no per-step awareness of them, and each is cleared through its
 * own real button — the way a visitor would. "Not now" is the alerts answer:
 * it makes no permission request and snoozes for the page's session.
 */
async function dismissBlockingModals(page: Page): Promise<void> {
  await page.addLocatorHandler(page.getByTestId("agreement-gate"), async () => {
    await page.getByTestId("agreement-accept").click();
  });
  await page.addLocatorHandler(page.getByTestId("alerts-prompt"), async () => {
    await page.getByTestId("alerts-dismiss").click();
  });
}

/** Screenshot to `${dir}/${name}.png` (mkdir -p), returning the path. */
export async function snap(page: Page, dir: string, name: string): Promise<string> {
  await mkdir(dir, { recursive: true });
  const path = join(dir, `${name}.png`);
  await page.screenshot({ path, fullPage: true });
  return path;
}
