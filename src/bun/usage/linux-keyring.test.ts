import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  __resetLinuxKeyringCooldownForTest,
  __setLinuxKeyringReaderForTest,
  readLinuxKeyringSecret,
} from "./linux-keyring.ts";

const tempDirs: string[] = [];

function makeBinDir(bins: Record<string, string>): string {
  const dir = mkdtempSync(path.join(tmpdir(), "agetor-keyring-bin-"));
  tempDirs.push(dir);
  for (const [name, script] of Object.entries(bins)) {
    const file = path.join(dir, name);
    writeFileSync(file, `#!/bin/sh\n${script}\n`);
    chmodSync(file, 0o755);
  }
  return dir;
}

afterEach(() => {
  __setLinuxKeyringReaderForTest(null);
  __resetLinuxKeyringCooldownForTest();
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()!;
    rmSync(d, { recursive: true, force: true });
  }
});

describe("readLinuxKeyringSecret", () => {
  test("skips spawning off linux or without a session bus", async () => {
    const binDir = makeBinDir({
      python3: "echo leaked; exit 0",
    });
    expect(
      await readLinuxKeyringSecret("copilot-cli", "u", {
        platform: "darwin",
        env: { PATH: binDir, DBUS_SESSION_BUS_ADDRESS: "unix:path=/tmp/bus" },
      }),
    ).toBeNull();
    expect(
      await readLinuxKeyringSecret("copilot-cli", "u", {
        platform: "linux",
        env: { PATH: binDir },
      }),
    ).toBeNull();
  });

  test("reads an unlocked secret via python3 Gio and does not arm cooldown on miss", async () => {
    const binDir = makeBinDir({
      // argv: -c <script> <service> <username>
      python3: 'if [ "$4" = "hit" ]; then printf "gho_secret"; fi; exit 0',
    });
    const opts = {
      platform: "linux" as const,
      env: { PATH: binDir, DBUS_SESSION_BUS_ADDRESS: "unix:path=/tmp/bus" },
    };
    expect(await readLinuxKeyringSecret("copilot-cli", "miss", opts)).toBeNull();
    // Miss exited 0, so cooldown was NOT armed and the next lookup succeeds.
    expect(await readLinuxKeyringSecret("copilot-cli", "hit", opts)).toBe("gho_secret");
  });

  test("falls back to secret-tool when python3 lacks gi.repository.Gio (exit 2)", async () => {
    const binDir = makeBinDir({
      python3: "exit 2",
      // argv: lookup service <svc> username <user>
      "secret-tool": 'if [ "$3" = "gemini" ] && [ "$5" = "antigravity" ]; then printf "tok-from-secret-tool"; fi; exit 0',
    });
    const got = await readLinuxKeyringSecret("gemini", "antigravity", {
      platform: "linux",
      env: { PATH: binDir, XDG_RUNTIME_DIR: "/run/user/1000" },
    });
    expect(got).toBe("tok-from-secret-tool");
  });

  test("arms cooldown on bus error or timeout so broken sessions are not polled repeatedly", async () => {
    const counterFile = path.join(mkdtempSync(path.join(tmpdir(), "agetor-kr-cnt-")), "n");
    tempDirs.push(path.dirname(counterFile));
    writeFileSync(counterFile, "0");
    const binDir = makeBinDir({
      python3: `echo x >> "${counterFile}"; exit 1`,
    });
    const opts = {
      platform: "linux" as const,
      env: { PATH: `${binDir}:/bin:/usr/bin`, DBUS_SESSION_BUS_ADDRESS: "unix:path=/tmp/bus" },
    };
    expect(await readLinuxKeyringSecret("copilot-cli", "u", opts)).toBeNull();
    expect(await readLinuxKeyringSecret("copilot-cli", "u", opts)).toBeNull();
    const { readFileSync } = await import("node:fs");
    expect(readFileSync(counterFile, "utf8").trim().split("\n")).toHaveLength(1);
  });
});
