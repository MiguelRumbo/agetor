# Agetor en Linux (fork personal)

Estado del port de Agetor a Linux en este fork. Prioridades: **1) que compile, 2) que tenga UI**.
La estrategia elegida y por qué está en [ADR 0002](adr/0002-linux-core-headless-navegador.md).

## Resumen

Agetor corre en Linux como **core compilado + UI en el navegador**:

- El binario `agetor` (CLI) lleva dentro el core: `agetor __daemon` arranca `src/bun/headless.ts`, que no importa Electrobun.
- La UI es la misma app React del escritorio, compilada con `vite build` y servida en `:5173`. Habla con el core por HTTP + SSE (y WebSocket para las terminales), igual que dentro de la ventana de Electrobun.
- Cada agente corre en su propio proceso aparte (un *agent host*, ver [agent-host.md](architecture/agent-host.md)), así que sobrevive a reiniciar el core y se reconecta. Hasta diciembre de 2026 eso lo hacía `tmux`; ya no se usa ni hace falta instalarlo.

> **Desde la sincronización del 2026-12-22 hay dos formas de usar Agetor en Linux.** La de este documento (core + navegador) sigue igual. El upstream añadió además una **app de escritorio nativa** para Linux (Electrobun con WebKitGTK 4.1): ver [architecture/linux.md](architecture/linux.md). Las dos usan `~/.agetor`, así que no deben correr a la vez sobre los mismos datos. La app nativa no se ha probado en este fork.

## Requisitos

- Bun ≥ 1.3.5 (verificado con 1.4.4)
- Git
- `curl`, `xdg-open` (para `scripts/linux.sh open`)
- Al menos un harness CLI (`claude`, `codex`, …) instalado y con sesión iniciada

## Uso

```bash
bun install
scripts/linux.sh build     # bun install + vite build + binario artifacts-linux/agetor-linux-<arch>
scripts/linux.sh start     # arranca core + UI e imprime la URL (compila si falta algo o cambió el commit)
scripts/linux.sh open      # abre la URL en el navegador
scripts/linux.sh status
scripts/linux.sh stop      # espera hasta 15 s; los agentes siguen vivos en sus procesos; el próximo start los reengancha
```

- Datos en `~/.agetor` (override: `AGETOR_DATA_DIR`). Para desarrollo usa otro directorio, p. ej. `AGETOR_DATA_DIR=~/.agetor-dev`.
- Puerto del core `4317` (override: `AGETOR_API_PORT`). La UI tiene que estar en `:5173`, porque es el origen que el core acepta (`ALLOWED_ORIGINS` en `src/bun/server.ts`).
- El navegador usa el **token maestro** (está en el hash de la URL, nunca en la query), así que la UI tiene acceso a las mismas rutas que la app de escritorio. Se guarda con permisos 0600 en `$AGETOR_DATA_DIR/linux-run/token`. Queda en el historial del navegador: es aceptable para uso personal en local.
- El CLI (`artifacts-linux/agetor-linux-<arch> ls`, `add`, `logs`, …) se conecta al mismo core a través de `agetor-core.json`.
- Para desarrollo de la UI con HMR sigue sirviendo `scripts/dev-headless.sh` (core desde el código fuente + Vite dev).

## Adaptación de la sincronización (2026-12-21)

Con datos desechables y **Claude Code real** (Haiku), desde Chromium:

| Prueba | Resultado |
|---|---|
| Confiar en la carpeta, responder una pregunta y que escriba un archivo | ✅ Pasa a **Review** |
| Reiniciar el core a mitad de un turno | ✅ Reconecta con el mismo agent host y termina |
| Pestaña de cambios, enlace externo en pestaña nueva, borrar la tarea | ✅ |
| Perfil de Antigravity en `yolo` por CLI | ✅ (sin turno real de `agy`) |

### Enlaces externos en el navegador (`src/mainview/lib/api.ts`)

**Síntoma:** un clic en un enlace solo mostraba un error. **Causa:** `/open-external` responde 501 sin escritorio. **Arreglo:** ante un 501, `api.openExternal` abre una pestaña (solo `http`, `https` y `mailto`) y lo recuerda para abrir sin esperar al core la siguiente vez.

## App de escritorio nativa desde el fork

`bun run build:linux` compila la app con los cambios del fork. **Borra `artifacts-linux/`**, donde vive el binario `agetor`: después hay que ejecutar `scripts/linux.sh build`, o compilar la app en un worktree aparte. El instalador queda en `artifacts-linux/Agetor-linux-<arch>.tar.gz` (extraer y ejecutar `./installer`).

La app descarga sola las actualizaciones, así que `DEFAULT_UPDATE_BASE_URL` (`scripts/build-channel.ts`) apunta a las releases del fork y no a las del original, que pisarían los cambios. Como el fork no publica releases, no se actualiza sola: se recompila. No instalar la app publicada por `alamops/agetor`.

Verificado el 2026-12-21: compila, `verify-release.ts --linux-bundle` la da por buena y arranca (core y ventana) con un `HOME` desechable. No se revisó la interfaz dentro de la ventana.

## Qué se verificó tras la sincronización (2026-12-22, Linux x86_64, Bun 1.4.5)

Con `scripts/linux.sh`, un directorio de datos desechable y un `codex` de mentira:

| Prueba | Resultado |
|---|---|
| `build`, `start`, `status`, `stop` | ✅ El binario ahora queda en `artifacts-linux/` (antes `artifacts/`); el script se ajustó |
| La UI responde y el core contesta errores en español | ✅ (la UI no se miró en un navegador) |
| Tarea con worktree propio, de principio a fin | ✅ Pasa a **Review** |
| Reiniciar el core a mitad de turno | ✅ Se reconecta al mismo agent host y la tarea termina |
| Cancelar, `agetor ls` y `agetor usage` | ✅ |
| Base de datos de `main` y de la rama anterior | ✅ Se actualizan y conservan la telemetría |

## Qué se verificó antes de la sincronización (2026-11-11, Linux x86_64, Bun 1.4.4, tmux 3.4)

| Prueba | Resultado | Cómo |
|---|---|---|
| `bun run typecheck` | ✅ | `tsc --noEmit` sin errores |
| `vite build` | ✅ | `dist/` generado |
| `bun run build:cli` → `artifacts-linux/agetor-linux-x64` | ✅ | ELF x86-64, 114 MB |
| El core compilado arranca | ✅ | 86 migraciones aplicadas, `api listening on http://127.0.0.1:…`, PATH rehidratado desde el shell de login |
| Autenticación | ✅ | `/tasks` sin token → 401; con token → 200 |
| La UI carga en Chromium contra el core | ✅ | Playwright: tablero, formulario de tarea, harnesses detectados |
| Tarea con worktree aislado | ✅ | Worktree en `$AGETOR_DATA_DIR/worktrees/<id>` y rama propia |
| Agente en tmux, salida en vivo y estado | ✅ (tras arreglo) | Harness codex con un stub: el mensaje del agente llega a la UI, `exit:0`, la tarjeta pasa a **Review** y el archivo creado por el agente aparece en el worktree |
| Reiniciar el core a mitad de turno | ✅ | La sesión tmux sobrevive, `reattached to 1 live tmux session(s)`, *"reconnected to live session after agetor restart"* y la tarea termina en Review |
| `scripts/linux.sh start/status/stop` | ✅ | El puerto de la UI queda libre tras `stop` |
| Tests unitarios (`src/bun` + `src/shared`, un proceso por archivo) | 324/339 archivos verdes; 9072 pass / 76 fail / 92 skip | Ver [Tests en Linux](#tests-en-linux) |

**No verificado todavía:** Claude Code real (solo se usó un stub de codex), la terminal interactiva en la UI (los tests de `terminals.ts` sí pasan), notificaciones, diálogos nativos y Electrobun en Linux.

## Arreglos hechos para Linux

### codex: el agente moría al empezar el turno (`src/bun/codex-tmux.ts`)

> **Ya no aplica (2026-12-22):** el upstream quitó `tmux` y ese archivo. Queda como historia.

**Síntoma:** cada turno de codex terminaba en `blocked` con *"tmux session … ended unexpectedly"* y un log vacío.

**Causa raíz:** el driver lanzaba `sh -c 'exec <codex> < prompt > log 2>&1'` dentro de tmux. Con stdin, stdout y stderr redirigidos a archivos y `exec`, ningún proceso del panel conserva abierto el PTY esclavo. En Linux el maestro del PTY devuelve `EIO`, tmux da el panel por muerto y manda SIGHUP al agente. Los PTY de macOS no se cuelgan así, por eso no aparecía en el upstream. Lo reproduje fuera de Agetor con `tmux new-session -d -- sh -c 'exec sh -c "x=$(cat); …" < p.txt > out.txt 2>&1'`, que se corta en el primer `cat`/`sleep`.

**Arreglo:** `3<&0` antes de las redirecciones, para que el agente herede el PTY en el descriptor 3 y el panel siga vivo.

**Revisados y no afectados:**
- gemini: usa `exec`, pero stdin sigue siendo el PTY.
- cursor, antigravity, copilot y opencode 1.x: no usan `exec`; el `sh` padre mantiene el PTY.
- servidor opencode 2: stdin sigue en el PTY.
- claude: es un REPL interactivo en el PTY.

### CLI: todas las rutas se rechazaban (`src/bun/caller-fs.ts`)

**Síntoma:** `agetor projects add <dir>` (y cualquier ruta que el CLI pasa al core) respondía *"path does not exist"* / `403 path-not-accessible`.

**Causa raíz:** la sonda de rutas del caller CLI usaba sintaxis BSD. `stat -f %HT` en GNU significa "estado del sistema de archivos" y sale con 1. Además, en GNU `tar -L` es `--tape-length`, no "seguir symlinks".

**Arreglo:** según la plataforma, `stat -c %F` y `tar --dereference` en Linux. `caller-fs.test.ts` pasa de 21 fallos a 0, y `route-policy-endpoint` también queda en verde.

### UI: no se podían registrar proyectos (`SelectProjectsDialog.tsx`)

**Síntoma:** El botón «Add folder» necesita un camino alternativo en Linux. Llama a `/projects/pick`, que necesita el diálogo nativo de Electrobun y responde 501 en headless; el picker se tragaba el error.

**Arreglo:** ante un 501, la UI pide la ruta absoluta con `window.prompt` y la registra con `POST /projects` (`api.addProject`). Verificado con Playwright: registra el proyecto y lo deja seleccionado en el formulario. En la app de escritorio el camino no cambia, porque allí nunca hay 501.

### Uso de Claude Code congelado (`src/bun/usage/creds.ts`)

> **Ya no aplica (2026-12-22):** el uso de Claude lo da ahora el propio `claude`, sin leer su token. `creds.ts` ya no existe.

**Síntoma:** el medidor de uso de Claude Code no se actualizaba, ni siquiera con el refresco manual. El snapshot decía `source: cache` y tenía horas de antigüedad.

**Causa raíz:** para la cuenta principal, `claudeConfigRoot` devolvía `null`, que significa "el token está en el llavero de macOS". En Linux no hay llavero: claude guarda el login en `~/.claude/.credentials.json`. Sin token, el proveedor nunca llamaba a la API y se quedaba con la caché `cachedUsageUtilization` de `~/.claude.json`, que el CLI actualiza poco.

**Arreglo:** fuera de macOS, la cuenta principal usa `<HOME>/.claude` como raíz (el `HOME` del env map si lo hay; si no, el del usuario). En macOS no cambia nada. Verificado con una llamada real: `source: api` y datos al momento.

### Cuotas de Copilot y Antigravity sin datos (`src/bun/usage/linux-keyring.ts`, `copilot-usage.ts`, `antigravity-usage.ts`)

> **Desde la sincronización de 2026-12:** Antigravity ya no lee el token ni el keyring. Su uso sale de `agy usage --json` (lector del upstream), así que la parte de Antigravity de esta entrada ya no aplica. La de Copilot sigue igual.

**Síntoma:** los medidores de cuota de GitHub Copilot y Antigravity (`agy`) aparecían siempre como `unavailable` (*"No Copilot login found…"* / *"No Antigravity login found…"*), aunque ambos CLIs tuvieran sesión iniciada.

**Causa raíz:** en escritorios Linux con Secret Service (`org.freedesktop.secrets`), `copilot` guarda el token OAuth en el keyring (`service="copilot-cli"`, `username="https://github.com:<login>"`) dejando `config.json` sin `authTokens`, y `agy` guarda su payload JSON en el keyring (`service="gemini"`, `username="antigravity"`) sin escribir `~/.gemini/antigravity-cli/antigravity-oauth-token`. Además, `copilot-usage.ts` no consultaba `COPILOT_GITHUB_TOKEN`/`GH_TOKEN`/`GITHUB_TOKEN`.

**Arreglo:** `linux-keyring.ts` lee ítems ya desbloqueados de `org.freedesktop.secrets` por D-Bus (`python3` + `gi.repository.Gio`, con respaldo `secret-tool`) sin pedir desbloqueo interactivo ni bloquear el poller. `copilot-usage.ts` resuelve tokens de entorno, `config.json` y el keyring acotado al `<login>` del `config.json` de ese harness; `antigravity-usage.ts` consulta el keyring solo para la cuenta principal sin `HOME` propio.

### Botón «Open terminal» de un harness en Linux nativo (`src/bun/linux-terminal.ts`, `src/bun/server.ts`)

**Síntoma:** pulsar el icono de terminal de un harness en Ajustes → Harnesses fallaba con 501 (*"Opening a terminal from the UI is only available on macOS…"*).

**Causa raíz:** `POST /harnesses/:id/open-terminal` solo contemplaba `osascript` + `Terminal.app` en macOS y `wt.exe` bajo WSL. Además, en Ubuntu 24.10+ `/usr/bin/x-terminal-emulator` enlaza directo a `ptyxis`, que rechaza `-e` y requiere `--new-window --`.

**Arreglo:** `linux-terminal.ts` detecta sesión gráfica (`DISPLAY` / `WAYLAND_DISPLAY`) y elige `$TERMINAL`, `xdg-terminal-exec`, `x-terminal-emulator` (resolviendo su symlink real) o un emulador conocido (`ptyxis`, `gnome-terminal`, `kgx`, `konsole`, `kitty`, `alacritty`, `wezterm`, `ghostty`, `xfce4-terminal`, `xterm`, …) con los flags de cada uno, ejecutando el CLI del harness seguido de un shell de login interactivo. Sin sesión gráfica mantiene el 501 con `agetor harness shell <id>`.

## Problemas conocidos en Linux (sin arreglar)

| Qué | Dónde | Efecto | Prioridad |
|---|---|---|---|
| Notificaciones del SO | `src/bun/headless-notifications.ts:271` | El core headless no notifica fuera de macOS | Baja |
| "Mostrar en el explorador" | `revealPath` solo existe en el escritorio (`src/bun/index.ts`) | La ruta responde 501 en headless | Baja |
| Arrastrar archivos con ruta real | `src/bun/drag-pasteboard.ts` (AppKit) | Devuelve `[]`. Usar los botones Files/Folder o `@ruta` | Baja |
| Actualizaciones | `/updates/status` → 501 en headless | Se actualiza con `scripts/linux.sh stop`, copia de `~/.agetor/agetor.sqlite*`, `git pull` y `scripts/linux.sh start` | n/a |
| Ejecutar en segundo plano al iniciar sesión | `src/bun/background-derive.ts:98` | Deshabilitado fuera de macOS. Alternativa futura: unidad systemd `--user` | Baja |
| Selector nativo de archivos para referencias (botones Files/Folder del prompt) | `/refs/pick` → 501 en headless | Hay que escribir `@ruta` en el prompt. Los proyectos sí tienen fallback (ver arriba) | Media |
| La UI dejó de cargar una vez (2026-11-15), sin causa conocida | `scripts/linux.sh` | El core del script no tiene modo idle (`AGETOR_DAEMON_IDLE_MS=0`) y siguió vivo, según `~/.agetor/daemon.log`. Lo que se apaga a los 5 min son los cores que arranca el CLI `agetor` cuando no encuentra uno. Ahora `core.log`/`ui.log` se anexan con marca `=== start …`: si vuelve a pasar, mirar ahí antes del `restart` | Media |
| Discovery de capacidades en modo "disclaim" | `src/bun/discovery-fs.ts`, `task-dir-fs.ts`, `core-file-read.ts` | Usan `stat -f` y `tar -L` de BSD, pero solo con el disclaim activo, que nunca ocurre fuera de macOS | Ninguna |

## Tests en Linux

Ejecución archivo por archivo (`bun test <archivo>`, con socket tmux propio por archivo). Fallan 15 archivos:

- **Userland BSD:** `caller-fs` (21) y `route-policy-endpoint` (1), **arreglados**. Queda `tar-read` (1): el propio test crea el archivo con `tar -L` de BSD; es un fallo solo del test.
- **Modo "disclaim" de macOS forzado en tests:** `task-dir-fs` (22), `core-file-read` (19), `files-preview-endpoint` (3). En producción ese camino solo se usa en macOS.
- **Artefactos del entorno donde se midió (root, sin `node_modules`):** `ref-tree` (1), `bundle-endpoint` (1), `route-policy` (no cargaba: faltaba `typescript`, ya instalado).
- **Deterministas, causa sin aislar:** `reconcile` (cancelación con timeout de 5 s), `orchestrator-harness-swap` (1), `harness-stacks` (1, probablemente la rama de Keychain de darwin en `claudeKeychainEvidence`), `pipeline-human-step-resume-spike` (1), `fixtures/opencode/fake-serve` (1), `opencode-server` (1, parada en tmux SF7). Hay que reproducirlos como usuario no root antes de concluir. Alguno podría ser este mismo problema de PTY en otros caminos.

## Lo que se rompe o no aplica en macOS

Este fork no se usa en macOS, así que lo siguiente se documenta pero no se arregla:

- `scripts/linux.sh` es solo para Linux. En macOS se usa la app (`bun run build`).
- `src/bun/caller-fs.ts`: en darwin conserva exactamente los flags anteriores (`-f %HT`, `-L`); el `case` solo añade alternativas en minúsculas. No verificado en macOS.
- `SelectProjectsDialog.tsx`: el fallback solo se activa con un 501, que la app de escritorio no devuelve.
- El fork quitó los workflows de GitHub Actions: no hay CI ni releases (`architecture/linux.md` y `windows.md` siguen describiendo los del upstream).
- No se ha cambiado nada más del camino de macOS (Electrobun, ayudantes nativos, firma y actualizaciones).

## Siguientes pasos

1. Probar un turno real de Antigravity y de Codex.
2. Reproducir como usuario no root los 6 tests deterministas que siguen fallando.
3. Ventana nativa: el upstream ya la trae (`bun run build:linux`, [architecture/linux.md](architecture/linux.md)). Falta probarla en este equipo y decidir si sustituye a `scripts/linux.sh`.
4. Windows: el mismo core bajo WSL2, con la UI desde el navegador de Windows por `localhost`.
