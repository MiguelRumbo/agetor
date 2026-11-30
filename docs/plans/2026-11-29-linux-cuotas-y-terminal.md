# Cuotas de Copilot / Antigravity y apertura de terminal en Linux

- **Fecha:** 2026-11-29
- **Rama:** `fix/linux-cuotas-y-terminal`
- **Alcance:** fork Linux (`src/bun/usage/`, `src/bun/server.ts`, `docs/architecture/`, `docs/linux-port.md`)

## Contexto y diagnóstico

1. **Cuota de GitHub Copilot (`src/bun/usage/copilot-usage.ts`):**
   `readCopilotToken` solo leía `authTokens` en `$COPILOT_HOME/config.json` asumiendo texto plano en Linux. En escritorios Linux con Secret Service (`org.freedesktop.secrets`), Copilot CLI guarda `lastLoggedInUser`/`loggedInUsers` en `config.json` pero almacena el token OAuth en el keyring (`service="copilot-cli"`, `username="https://github.com:<login>"` o `:github`), además de dar prioridad a `COPILOT_GITHUB_TOKEN` > `GH_TOKEN` > `GITHUB_TOKEN` (excepto PATs clásicos `ghp_`).
2. **Cuota de Antigravity (`src/bun/usage/antigravity-usage.ts`):**
   `readAntigravityToken` solo leía `<HOME>/.gemini/antigravity-cli/antigravity-oauth-token`. `agy` usa `ChainedAuth` y en Linux con Secret Service guarda el mismo payload JSON (`{ token: { access_token, expiry, … } }`, con posible prefijo `go-keyring-base64:` de `zalando/go-keyring`) en el keyring (`service="gemini"`, `username="antigravity"`), sin escribir el archivo en disco.
3. **Botón «Open in Terminal» de un harness (`src/bun/server.ts`, `POST /harnesses/:id/open-terminal`):**
   Solo tenía rama para `darwin` (`osascript` + `Terminal.app`) y WSL (`wt.exe`). En Linux nativo respondía siempre `501`. En escritorios Linux (`DISPLAY` o `WAYLAND_DISPLAY`) existen lanzadores estándar (`$TERMINAL`, `xdg-terminal-exec`, `x-terminal-emulator` resuelto por symlink a `ptyxis`, `gnome-terminal`, `kgx`, `kitty`, `alacritty`, `konsole`, `wezterm`, `xfce4-terminal`, `xterm`, etc.).

## Tareas

### Tarea 1 — Lector de keyring en Linux + cuota de Copilot
- **Subsistema:** `usage` / `harness-copilot`
- **Archivos:**
  - Nuevo `src/bun/usage/linux-keyring.ts`: consulta no bloqueante de ítems ya desbloqueados (`SearchItems` → solo `unlocked`, nunca `Unlock`, sesión `plain`, `GetSecrets`) sobre `org.freedesktop.secrets` vía `coreSpawn` (`python3` + `gi.repository.Gio`, con respaldo `secret-tool` si `Gio` no está disponible), timeout de 3 s, cooldown ante fallos del bus y seam de test.
  - `src/bun/usage/copilot-usage.ts`: precedencia de tokens de entorno (`COPILOT_GITHUB_TOKEN` > `GH_TOKEN` > `GITHUB_TOKEN`, descartando `ghp_`; solo la cuenta sin `home`/`COPILOT_HOME` hereda `process.env`), luego `authTokens` en `config.json`, y finalmente keyring `copilot-cli` acotado al `<login>` de `github.com` registrado en el `config.json` de ese harness.
- **Tests:** `src/bun/usage/linux-keyring.test.ts` y nuevos casos en `src/bun/usage/copilot-antigravity-usage.test.ts` (fallan antes del cambio).
- **Doc:** `docs/architecture/harness-copilot.md` (§ Usage).

### Tarea 2 — Cuota de Antigravity desde keyring en Linux
- **Subsistema:** `usage` / `harness-antigravity`
- **Archivos:**
  - `src/bun/usage/antigravity-usage.ts`: `resolveAntigravityToken` lee primero `<HOME>/.gemini/antigravity-cli/antigravity-oauth-token`; si no existe y el harness es la cuenta principal sin `HOME` propio (`!harness.home && !harness.env?.HOME`, evitando fuga entre cuentas), consulta `readLinuxKeyringSecret("gemini", "antigravity")` y soporta el prefijo opcional `go-keyring-base64:`.
- **Tests:** casos en `src/bun/usage/copilot-antigravity-usage.test.ts` (lectura desde keyring en cuenta principal, decodificación `go-keyring-base64:`, aislamiento cuando el harness define `home` o `env.HOME`).
- **Doc:** `docs/architecture/harness-antigravity.md` (§ Usage).

### Tarea 3 — «Open in Terminal» para harnesses en Linux nativo
- **Subsistema:** `harnesses` / `server`
- **Archivos:**
  - Nuevo `src/bun/linux-terminal.ts`: resolución pura y testeable del emulador de terminal en Linux gráfico (`DISPLAY` o `WAYLAND_DISPLAY`), respetando `$TERMINAL`, `xdg-terminal-exec`, `x-terminal-emulator` (resolviendo symlink real, p. ej. `ptyxis` que exige `--new-window --` en lugar de `-e`) y emuladores conocidos, ejecutando `<buildHarnessTerminalCommand(harness)>; exec "${SHELL:-bash}" -l` mediante `coreSpawn`.
  - `src/bun/server.ts`: conectar la rama de Linux nativo en `POST /harnesses/:id/open-terminal` (manteniendo 501 si no hay sesión gráfica o emulador instalado, y 502 si el lanzador falla al arrancar).
- **Tests:** `src/bun/linux-terminal.test.ts`.
- **Doc:** `docs/linux-port.md` (mover de problemas conocidos a arreglos hechos para Linux).

### Tarea 4 — Verificación y cierre
- Ejecutar `bun run typecheck` y tests unitarios afectados (`usage`, `linux-terminal`, `core-spawn-allowlist`, `claudemd-citations`, `route-policy`), sin tocar el puerto `4317` ni `~/.agetor`.
- Registrar entrada en `docs/BITACORA.md`, hacer push de la rama y abrir PR contra `MiguelRumbo/agetor` (`main`).
