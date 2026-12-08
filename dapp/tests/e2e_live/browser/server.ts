/**
 * Local vite dev-server driver for the live-soak browser layer.
 *
 * Spawns the dapp's own vite (from the dapp root) with the two env knobs the
 * harness relies on:
 *   - PUBLIC_E2E_SIGNER=1  → enables src/util/e2eSigner.ts (localStorage-seeded
 *     keypair signer; statically dead-code-eliminated in prod builds)
 *   - E2E_PROXY_TARGET     → vite.config.ts proxies "/api" at this backend
 *
 * Same process-tree hygiene as scripts/e2e/harness.ts startMock: clear stale
 * squatters on the port first, spawn detached (own process group), kill the
 * whole group on stop().
 *
 * Platform note: POSIX gets process groups (`detached` + `kill(-pid)`) and
 * `lsof`; Windows has neither, so there the child is spawned via `npx.cmd`
 * (plain "npx" is not an executable image and spawn fails ENOENT) and the tree
 * is cleared with `taskkill /T`. Port clearing is best-effort on both — if it
 * fails, vite's own `--strictPort` is what reports the conflict.
 */
import { execSync, spawn, type ChildProcess } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// tests/e2e_live/browser/server.ts → dapp/
const DAPP_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

const DEFAULT_PORT = 5199;
const STARTUP_TIMEOUT_MS = 30_000;
const IS_WINDOWS = process.platform === "win32";

/** PIDs listening on `port`, killed. Best-effort: [] when nothing or no tool. */
function clearPort(port: number): string[] {
  try {
    if (IS_WINDOWS) {
      const out = execSync(
        `powershell -NoProfile -Command "(Get-NetTCPConnection -LocalPort ${port} -State Listen -ErrorAction SilentlyContinue).OwningProcess"`,
        { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
      );
      const pids = [...new Set(out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean))];
      for (const pid of pids) {
        try {
          execSync(`taskkill /PID ${pid} /T /F`, { stdio: "ignore" });
        } catch {
          /* already gone, or not ours to kill */
        }
      }
      return pids;
    }
    const pids = execSync(`lsof -ti tcp:${port}`, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
      .split("\n")
      .filter(Boolean);
    if (pids.length > 0) execSync(`kill ${pids.join(" ")}`, { stdio: "ignore" });
    return pids;
  } catch {
    // lsof exits 1 when the port is free; the powershell/taskkill path throws
    // the same way when there is nothing to clear.
    return [];
  }
}

export interface UiServer {
  url: string;
  stop(): Promise<void>;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function startUiServer(opts: { backendUrl: string; port?: number }): Promise<UiServer> {
  const port = opts.port ?? DEFAULT_PORT;

  // A previous run's vite can survive its parent's kill (the npx wrapper dies,
  // the vite grandchild keeps the port) and then serve STALE code while our
  // fresh child dies on --strictPort. Clear the port before spawning.
  const stale = clearPort(port);
  if (stale.length > 0) {
    console.warn(`[ui-server] killing stale process(es) on :${port}: ${stale.join(", ")}`);
    await sleep(500);
  }

  const child: ChildProcess = spawn("npx", ["vite", "--port", String(port), "--strictPort"], {
    cwd: DAPP_ROOT,
    env: {
      ...process.env,
      PUBLIC_E2E_SIGNER: "1",
      E2E_PROXY_TARGET: opts.backendUrl,
    },
    stdio: "ignore",
    // Windows has no process groups to detach into; the tree is killed by pid
    // with `taskkill /T` in stop() instead.
    detached: !IS_WINDOWS,
    // npx is npx.cmd here, and since Node 20.12 spawning a .cmd without a
    // shell fails EINVAL — so the Windows child is cmd.exe, whose whole tree
    // taskkill /T then takes down.
    shell: IS_WINDOWS,
    windowsHide: true,
  });

  let exited = false;
  child.on("exit", () => {
    exited = true;
  });

  const url = `http://localhost:${port}`;

  const stop = async (): Promise<void> => {
    if (IS_WINDOWS) {
      // /T takes the npx.cmd wrapper AND the vite grandchild that holds the port.
      try {
        execSync(`taskkill /PID ${child.pid} /T /F`, { stdio: "ignore" });
      } catch {
        try {
          child.kill();
        } catch {
          /* already gone */
        }
      }
      const winDeadline = Date.now() + 5_000;
      while (!exited && Date.now() < winDeadline) await sleep(100);
      if (!exited) clearPort(port); // last resort: whoever still holds it
      return;
    }
    try {
      process.kill(-child.pid!, "SIGTERM"); // whole process group
    } catch {
      try {
        child.kill();
      } catch {
        /* already gone */
      }
    }
    const deadline = Date.now() + 5_000;
    while (!exited && Date.now() < deadline) await sleep(100);
    if (!exited) {
      try {
        process.kill(-child.pid!, "SIGKILL");
      } catch {
        /* already gone */
      }
    }
  };

  const deadline = Date.now() + STARTUP_TIMEOUT_MS;
  let up = false;
  while (Date.now() < deadline) {
    if (exited) break;
    try {
      const res = await fetch(url);
      // drain so the connection is released
      await res.text().catch(() => {});
      if (res.status === 200) {
        up = true;
        break;
      }
    } catch {
      /* not up yet */
    }
    await sleep(300);
  }
  if (!up) {
    await stop();
    throw new Error(
      exited
        ? `vite exited before serving on :${port} (port taken, or vite missing from node_modules?)`
        : `vite did not answer HTTP 200 on ${url} within ${STARTUP_TIMEOUT_MS / 1000}s`,
    );
  }

  return { url, stop };
}
