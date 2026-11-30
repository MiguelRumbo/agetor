import { describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { launchLinuxHarnessTerminal, resolveLinuxTerminalArgv } from "./linux-terminal.ts";

describe("resolveLinuxTerminalArgv", () => {
  test("returns null when neither DISPLAY nor WAYLAND_DISPLAY is present", () => {
    const argv = resolveLinuxTerminalArgv("copilot", {
      env: {},
      which: () => "/usr/bin/xdg-terminal-exec",
    });
    expect(argv).toBeNull();
  });

  test("prefers xdg-terminal-exec when TERMINAL is unset", () => {
    const argv = resolveLinuxTerminalArgv("COPILOT_HOME='/tmp/a' copilot", {
      env: { WAYLAND_DISPLAY: "wayland-0" },
      which: (cmd) => (cmd === "xdg-terminal-exec" ? "/usr/bin/xdg-terminal-exec" : null),
    });
    expect(argv).toEqual([
      "/usr/bin/xdg-terminal-exec",
      "--",
      "sh",
      "-lc",
      'COPILOT_HOME=\'/tmp/a\' copilot; exec "${SHELL:-bash}" -l',
    ]);
  });

  test("resolves x-terminal-emulator symlink to ptyxis and emits --new-window -- instead of -e", () => {
    const argv = resolveLinuxTerminalArgv("claude", {
      env: { DISPLAY: ":0" },
      which: (cmd) => (cmd === "x-terminal-emulator" ? "/usr/bin/x-terminal-emulator" : null),
      realpath: (p) => (p === "/usr/bin/x-terminal-emulator" ? "/usr/bin/ptyxis" : p),
    });
    expect(argv).toEqual([
      "/usr/bin/x-terminal-emulator",
      "--new-window",
      "--",
      "sh",
      "-lc",
      'claude; exec "${SHELL:-bash}" -l',
    ]);
  });

  test("honors $TERMINAL override and maps emulator-specific flags (wezterm, xfce4-terminal, alacritty)", () => {
    const env = { DISPLAY: ":0", TERMINAL: "wezterm" };
    expect(
      resolveLinuxTerminalArgv("agy", {
        env,
        which: (cmd) => (cmd === "wezterm" ? "/usr/bin/wezterm" : "/usr/bin/xdg-terminal-exec"),
      }),
    ).toEqual(["/usr/bin/wezterm", "start", "--", "sh", "-lc", 'agy; exec "${SHELL:-bash}" -l']);

    expect(
      resolveLinuxTerminalArgv("agy", {
        env: { DISPLAY: ":0", TERMINAL: "xfce4-terminal" },
        which: (cmd) => `/usr/bin/${cmd}`,
      }),
    ).toEqual(["/usr/bin/xfce4-terminal", "-x", "sh", "-lc", 'agy; exec "${SHELL:-bash}" -l']);

    expect(
      resolveLinuxTerminalArgv("agy", {
        env: { DISPLAY: ":0", TERMINAL: "alacritty" },
        which: (cmd) => `/usr/bin/${cmd}`,
      }),
    ).toEqual(["/usr/bin/alacritty", "-e", "sh", "-lc", 'agy; exec "${SHELL:-bash}" -l']);
  });
});

describe("launchLinuxHarnessTerminal", () => {
  test("succeeds on fast D-Bus handoff (exit 0), on a long-lived window process, and reports fast non-zero exits", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "agetor-linux-term-"));
    const pidFile = path.join(dir, "long.pid");
    try {
      const okBin = path.join(dir, "dbus-term");
      writeFileSync(okBin, "#!/bin/sh\nexit 0\n");
      chmodSync(okBin, 0o755);
      expect(await launchLinuxHarnessTerminal([okBin], 50)).toEqual({ ok: true });

      const longBin = path.join(dir, "long-term");
      writeFileSync(longBin, `#!/bin/sh\necho $$ > "${pidFile}"\nexec sleep 5\n`);
      chmodSync(longBin, 0o755);
      expect(await launchLinuxHarnessTerminal([longBin], 40)).toEqual({ ok: true });

      const failBin = path.join(dir, "bad-term");
      writeFileSync(failBin, "#!/bin/sh\nexit 2\n");
      chmodSync(failBin, 0o755);
      const failed = await launchLinuxHarnessTerminal([failBin], 50);
      expect(failed.ok).toBe(false);
      if (!failed.ok) expect(failed.error).toContain("bad-term exited 2");
    } finally {
      try {
        const { readFileSync } = await import("node:fs");
        const pid = Number(readFileSync(pidFile, "utf8").trim());
        if (pid > 0) process.kill(pid, "SIGTERM");
      } catch {
        // already exited
      }
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
