import { realpathSync } from "node:fs";
import path from "node:path";
import { coreSpawn } from "./core-spawn.ts";

/**
 * Native Linux desktop terminal launcher for `POST /harnesses/:id/open-terminal`
 * (`docs/linux-port.md`).
 *
 * Unlike macOS (`Terminal.app`) and WSL (`wt.exe`), Linux desktops expose
 * several terminal launchers with incompatible command flags:
 *  - `xdg-terminal-exec` (Default Terminal spec): `xdg-terminal-exec -- sh -lc …`
 *  - `ptyxis` (Ubuntu 24.10+ / GNOME default; `/usr/bin/x-terminal-emulator`
 *    symlinks directly to `/usr/bin/ptyxis`, which rejects `-e`):
 *    `ptyxis --new-window -- sh -lc …`
 *  - `gnome-terminal`, `kgx`, `kitty`, `foot`: `<bin> -- sh -lc …`
 *  - `wezterm`: `wezterm start -- sh -lc …`
 *  - `xfce4-terminal`, `mate-terminal`, `terminator`: `<bin> -x sh -lc …`
 *  - `alacritty`, `konsole`, `ghostty`, `tilix`, `lxterminal`, `xterm` (and
 *    unknown `$TERMINAL` values): `<bin> -e sh -lc …`
 *
 * After `harnessCmd` exits (e.g. `/login` followed by `/exit`), `exec "${SHELL:-bash}" -l`
 * leaves the window open at an interactive login shell, matching Terminal.app
 * and the WSL `wt.exe` branch.
 */

const LINUX_TERMINAL_CANDIDATES = [
  "xdg-terminal-exec",
  "x-terminal-emulator",
  "ptyxis",
  "gnome-terminal",
  "kgx",
  "konsole",
  "kitty",
  "alacritty",
  "wezterm",
  "ghostty",
  "xfce4-terminal",
  "tilix",
  "terminator",
  "mate-terminal",
  "lxterminal",
  "foot",
  "xterm",
] as const;

const LINUX_TERMINAL_FAST_FAIL_MS = 250;

export interface ResolveLinuxTerminalOptions {
  env?: Record<string, string | undefined>;
  which?: (cmd: string) => string | null;
  realpath?: (filePath: string) => string;
}

function nonBlank(v: string | undefined): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t.length > 0 ? t : null;
}

function defaultRealpath(filePath: string): string {
  try {
    return realpathSync(filePath);
  } catch {
    return filePath;
  }
}

function argvForTerminal(binPath: string, realBase: string, script: string): string[] {
  const base = path.basename(binPath);
  if (base === "xdg-terminal-exec") {
    return [binPath, "--", "sh", "-lc", script];
  }
  const kind = base === "x-terminal-emulator" ? realBase : base;
  switch (kind) {
    case "ptyxis":
      return [binPath, "--new-window", "--", "sh", "-lc", script];
    case "gnome-terminal":
    case "kgx":
    case "kitty":
    case "foot":
      return [binPath, "--", "sh", "-lc", script];
    case "wezterm":
      return [binPath, "start", "--", "sh", "-lc", script];
    case "xfce4-terminal":
    case "mate-terminal":
    case "terminator":
      return [binPath, "-x", "sh", "-lc", script];
    default:
      return [binPath, "-e", "sh", "-lc", script];
  }
}

/**
 * Pick the argv that opens `harnessCmd` in a new Linux GUI terminal window, or
 * `null` when no graphical session (`DISPLAY`/`WAYLAND_DISPLAY`) or terminal
 * emulator is available.
 */
export function resolveLinuxTerminalArgv(
  harnessCmd: string,
  opts: ResolveLinuxTerminalOptions = {},
): string[] | null {
  const env = opts.env ?? process.env;
  if (!nonBlank(env.DISPLAY) && !nonBlank(env.WAYLAND_DISPLAY)) return null;

  const which =
    opts.which ??
    ((cmd: string) => {
      if (cmd.includes("/")) return Bun.which(cmd) ?? null;
      return Bun.which(cmd, { PATH: env.PATH }) ?? null;
    });
  const realpath = opts.realpath ?? defaultRealpath;
  const script = `${harnessCmd}; exec "\${SHELL:-bash}" -l`;

  const userTerminal = nonBlank(env.TERMINAL);
  const candidates: string[] = [];
  if (userTerminal && !/\s/.test(userTerminal)) candidates.push(userTerminal);
  candidates.push(...LINUX_TERMINAL_CANDIDATES);

  for (const candidate of candidates) {
    const binPath = which(candidate);
    if (!binPath) continue;
    const realBase = path.basename(realpath(binPath));
    return argvForTerminal(binPath, realBase, script);
  }
  return null;
}

/**
 * Spawn `argv` detached from pipes so a long-lived GUI terminal (e.g. `kitty`,
 * `alacritty`, or the first `ptyxis` primary instance) never blocks on stderr
 * output, while still catching an immediate launch error within `fastFailMs`.
 */
export async function launchLinuxHarnessTerminal(
  argv: string[],
  fastFailMs = LINUX_TERMINAL_FAST_FAIL_MS,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const name = path.basename(argv[0] ?? "terminal");
  try {
    const proc = coreSpawn(argv, {
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const exit = await Promise.race([
      proc.exited,
      new Promise<"running">((resolve) => {
        timer = setTimeout(() => resolve("running"), fastFailMs);
      }),
    ]);
    clearTimeout(timer);
    if (exit !== "running" && exit !== 0) {
      return { ok: false, error: `Couldn't open terminal (${name} exited ${exit}).` };
    }
    proc.unref();
    return { ok: true };
  } catch (e) {
    return {
      ok: false,
      error: `Couldn't open terminal (${name}): ${e instanceof Error ? e.message : String(e)}`,
    };
  }
}
