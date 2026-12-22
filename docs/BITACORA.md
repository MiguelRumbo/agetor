# Bitácora de Agetor (fork personal)

Cronológica, append-only. Nuevas entradas al final. Toda decisión lleva `[quién]`.
Cuando supere ~2000 líneas, archivar en `bitacora/<año>-Q<n>.md` y dejar aquí índice + últimas.

---

## 2026-11-11 — Port a Linux (core headless + UI en navegador) y adopción de dev-stack

**Contexto:** Agetor solo se distribuye para macOS arm64; el fork se usa en Linux sin Mac. Prioridades: 1) que compile, 2) que tenga UI. Primero se hizo una auditoría de portabilidad sin tocar archivos (mapa de arquitectura, dependencias de macOS, procesos, tmux/PTY y matriz macOS/Linux/Windows) y después el paso 1 del plan.

**Hecho:**
- build: `bun run typecheck`, `vite build` y `bun run build:cli` (target `bun-linux-x64`) compilan en Linux.
- scripts: `scripts/linux.sh` (build/start/stop/status/open). Arranca el core compilado (`agetor __daemon`) y sirve `dist/` en `:5173`.
- fix(codex): `3<&0` en el comando de tmux. Sin él, el PTY del panel se colgaba en Linux y tmux mataba a codex al empezar el turno.
- fix(caller-fs): sonda de rutas del CLI con `stat -c %F` / `tar --dereference` en Linux (antes sintaxis BSD → todo `denied`).
- fix(ui): `ProjectPicker` pide la ruta y usa `POST /projects` cuando `/projects/pick` responde 501 (headless sin diálogo nativo).
- Verificado en Linux:
  - core arranca y autentica;
  - la UI carga en Chromium;
  - tarea con worktree aislado y agente (stub de codex) en tmux, salida en vivo y paso a Review;
  - reinicio del core a mitad de turno con reconexión a la sesión tmux;
  - alta de proyecto desde la UI y desde el CLI.
- tests: 324/339 archivos verdes antes de los arreglos; `caller-fs` y `route-policy*` quedan en verde después.
- docs: `docs/linux-port.md`, `docs/README.md`, ADR 0001 y 0002, `docs/traduccion-inventario.md`; sección del fork en `CLAUDE.md`.
- chore: `.claude/settings.json` registra el marketplace `dev-stack` y activa `metodo`, `superpowers`, `ponytail` e `interface-design`.

**Decisiones:**
- [MiguelRumbo] El fork es personal y solo para Linux: no se envían PRs al upstream. Lo que se rompa en macOS se documenta y no se arregla salvo que afecte al trabajo en curso.
- [MiguelRumbo] Cada cambio va en una rama aparte (`<tipo>/<tema>`), no en la rama de la sesión, y desde ella se abre el PR.
- [MiguelRumbo] Inventariar los textos visibles para traducirlos después con un modelo más económico.
- [Claude→MiguelRumbo] Ruta para Linux: core headless compilado + UI en navegador → ADR 0002.
- [Claude→MiguelRumbo] dev-stack adaptado a la estructura existente (sin reorganizar en módulos; `docs/architecture/` hace de `docs/modulos/`) → ADR 0001.
- [Claude] Modo de comentarios: `completos`, el estilo heredado del upstream.

**Descartado:**
- Electrobun en Linux como primer paso (riesgo de build: `build.copy` de ayudantes macOS, soporte sin verificar). Queda como siguiente paso.
- Tauri: añade Rust y no resuelve nada que la vía headless no resuelva.
- Windows nativo: depende de tmux; la vía prevista es WSL2.

**Pendientes:**
- [ ] Probar con Claude Code real (tarea, pregunta del agente, diff, commit).
- [ ] Reproducir como usuario no root los 6 tests deterministas que siguen fallando (ver `docs/linux-port.md`).
- [ ] Ventana nativa con Electrobun en Linux.
- [ ] Windows con WSL2.
- [~] Traducción de textos según `docs/traduccion-inventario.md`: UI del webview hecha con selector en Ajustes (ver `docs/i18n.md`); faltan core (`src/bun`), CLI/TUI y documentación.

**Siguiente paso sugerido:** usar `scripts/linux.sh start` con un harness real y anotar aquí lo que falle.

## 2026-11-11 — Traducción de la UI al español

**Decisiones:**
- [Claude] Sistema propio mínimo `t("texto inglés")` con diccionario en `src/mainview/lib/i18n/es.ts`, en vez de una librería (i18next, etc.): no añade dependencias y mantiene el inglés como idioma por defecto.
- [Claude] La clave es el texto inglés: los tests y e2e existentes (≈1150 búsquedas por texto) siguen pasando sin tocarlos.
- [Claude] El idioma vive en `localStorage` y cambiarlo recarga la página (se evalúa también en constantes de módulo).
- [Claude] Glosario del inventario respetado (Pendientes/Lista/En ejecución/Bloqueada/En revisión/Hecha; Harness, Worktree, Pipeline, Prompt sin traducir).

**Hecho:** rama `feat/traduccion-es`; selector en Ajustes → General; ≈650 cadenas de `src/mainview` (cabecera, nueva tarea, tarjetas, filtros, ajustes, pipelines, worktrees, GitHub, onboarding, menús, modos/esfuerzos).

**Verificado:** `bun run typecheck`, `bun test src/mainview src/shared` (único fallo: `StackBadge`, depende de la fecha del día, anterior a este cambio) y `vite build`. No se comprobó visualmente en el navegador.

**Pendientes:** core (`src/bun`), CLI/TUI, `README.md`; revisar visualmente cada pantalla y cadenas con ternarias/plantillas que quedaron en inglés.

## 2026-11-11 — Traducción del core y del CLI/TUI

**Decisiones:**
- [Claude] Un único idioma para UI, core y CLI: preferencia `locale` en `preferences` (rutas existentes, sin endpoint nuevo).
- [Claude] Errores del core traducidos en `json()` (único punto de paso, ~534 respuestas) con un traductor de plantillas compartido en `src/shared/i18n-core.ts`; estados del transcript traducidos al escribirlos en `saveAndEmit`.
- [Claude] CLI: traducción por fragmentos de plantilla para no tocar colores ni valores; `AGETOR_LANG` fuerza el idioma.
- [Claude] Quedan en inglés los mensajes que el cliente compara por texto (ver `docs/i18n.md`).

**Verificado:** `bun run typecheck`; tests de `src/cli` (salvo los de daemon/remote, que terminan el proceso de bun también sin este cambio), `orchestrator.test.ts`, `route-policy.test.ts` y los nuevos `src/bun/i18n.test.ts`, `src/cli/i18n.test.ts`. No se probó a mano contra un core real en español.

**Pendientes:** prosa larga de `--help`, salida del CLI armada fuera de `out(\`…\`)`, revisar visualmente UI/CLI, README.

## 2026-11-15 — Uso (cuota) de GitHub Copilot y Antigravity

**Decisiones:**
- [Claude] Dos proveedores nuevos para el registro de uso existente (`src/bun/usage/poller.ts`), sin rutas ni UI nuevas: `copilot-usage.ts` (GitHub `copilot_internal/user`, token de `$COPILOT_HOME/config.json`) y `antigravity-usage.ts` (Cloud Code `fetchAvailableModels`, token de `~/.gemini/antigravity-cli/antigravity-oauth-token`).
- [Claude] Antigravity: un medidor por grupo de cuota compartido (Gemini, Claude / GPT-OSS) en vez de uno por modelo. No se refresca el token OAuth (no tenemos el cliente de agy): si caducó, se informa `unavailable` con el aviso de ejecutar agy.
- [Claude] Se usa el host `daily-cloudcode-pa` porque el de producción devuelve todo al 100 %. Ambos endpoints están sin documentar: si cambian, el proveedor devuelve `error` y no rompe nada más.

**Verificado:** `bun test src/bun/usage/`, `bun run typecheck` y una llamada real a los dos proveedores con las cuentas locales (Copilot 24/200 premium; agy Gemini 1 %).

**Investigado (UI caída):** el core lanzado por `scripts/linux.sh` usa `AGETOR_DAEMON_IDLE_MS=0` y no tiene modo idle. En `daemon.log` siguió vivo hasta el SIGTERM del restart. Los "idle timeout" del log son de cores que arrancó el CLI `agetor` por su cuenta (5 min por defecto). Los logs del script se sobrescribían en cada arranque y no quedó el de la caída; ahora se anexan con marca de tiempo.

## 2026-11-15 — El uso de Claude Code no se actualizaba en Linux

**Decisión:**
- [Claude] Fuera de macOS, la cuenta principal de Claude lee su token de `~/.claude/.credentials.json`. Antes se buscaba en el llavero de macOS, que no existe en Linux, y el medidor se quedaba con la caché de `~/.claude.json`. Detalle en `docs/linux-port.md`.

**Verificado:** `bun test src/bun/usage/` (119 pasan), `bun run typecheck` y una llamada real (`source: api`, sesión al 7 %; la caché vieja decía 50 %).

## 2026-11-15 — El mensaje fijo del usuario se superponía al transcript

**Decisión:**
- [Claude] El contenedor fijo (sticky) del mensaje del usuario en el RunPanel pasa a tener el fondo del panel (`bg-card`) de borde a borde y a cubrir el padding superior del log. Antes era transparente y la burbuja solo ocupa el 85 % derecho, así que el texto que pasaba por debajo se veía a su lado. No se desactiva el modo sticky.

**Verificado:** `bun run typecheck` y tests de `sticky-sections` y `user-message-display`. Sin comprobación visual: el usuario pidió no compilar ni reiniciar mientras Agetor estaba en uso.

## 2026-11-19 — Sincronización del fork con upstream

- [Codex] Se integró `alamops/agetor@baaf699` sobre el historial del fork para conservar el port de Linux y la telemetría. La migración propia se registra como 093 con alias de `087_run_usage`, y el nuevo selector de proyectos mantiene la opción de escribir una ruta en modo headless.

## 2026-11-27 — `SQLiteError: database is locked` tumbaba el core

**Contexto:** con varios pipelines en paralelo el core se caía con `SQLiteError: database is locked` (`SQLITE_BUSY`, errno 5) desde `saveAndEmit` → `onChunk` → `flushCodexLog`/`flushAntigravityLog` (callback de `fs.watch`), y `daemon.log` mostraba varios `cli-daemon starting … launchedBy=cli, idle=300000` en segundos (19:38–19:40 hora local).

**Causa raíz:**
- [Claude] `src/bun/db.ts` abría la BD sin `busy_timeout`; bun:sqlite deja el valor por defecto de SQLite, 0. Cualquier otra conexión que tuviera el candado de escritura en ese instante hacía fallar la escritura del core al momento, y como el error salía de un watcher de logs de agente, terminaba el proceso. Reproducido en `db-busy-timeout.test.ts` (sin el cambio: `PRAGMA busy_timeout` = 0 y `SQLITE_BUSY` inmediato).
- [Claude] La otra conexión eran cores extra: cuando el core oficial se quedaba sin responder más de 800 ms (`probeLiveCore`), el CLI sin `--no-daemon` lo daba por muerto y arrancaba otro daemon (`ensureCore` → `spawnDaemon`), que abre y migra la BD al cargar `db.ts`. Los clientes de ApexFit ya usan `--no-daemon`; el alias `agetor` interactivo no.

**Decisión:**
- [Claude] `PRAGMA busy_timeout = 5000` (`SQLITE_BUSY_TIMEOUT_MS`), antes de cualquier otro pragma. Con un solo escritor no cambia nada; con contención breve espera en vez de caerse. No se toca el auto-arranque del CLI.

**Verificado:** `bun test src/bun/db-busy-timeout.test.ts` (falla sin el cambio, pasa con él), `bun run typecheck` y la suite `bun test`.

**No verificado:** el binario en uso no se recompiló ni reinició (había una oleada corriendo).

**Pendientes:**
- Recompilar (`scripts/linux.sh build`) y reiniciar el core cuando no haya oleada.
- Valorar que `ensureCore` no arranque otro core si el pid de `agetor-core.json` sigue vivo (core lento, no muerto), y que un `SQLITE_BUSY` que dure más de 5 s en un watcher no tumbe el proceso.

## 2026-11-27 — Robustez del core: núcleos duplicados, errores de BD en watchers y «core was unresponsive»

**Contexto:** pendientes del arreglo de `database is locked` (PR #11).

**Decisiones:**
- [Claude] `ensureCore` (`src/cli/daemon/supervisor.ts`) ya no arranca otro core si el de `agetor-core.json` tiene el pid vivo y el puerto acepta conexiones aunque no responda al probe de 800 ms: espera hasta `BUSY_CORE_WAIT_MS` (30 s) y, si no responde, falla con un error claro. Con `--no-daemon` también espera en vez de decir que no hay core. La comprobación del puerto descarta un pid reciclado.
- [Claude] El chunk handler del orquestador registra y descarta la línea cuando `saveAndEmit` lanza un `SQLiteError` con el run vivo; antes la excepción salía de un callback de `fs.watch` y mataba el core. Otros errores siguen lanzándose.
- [Claude] «core was unresponsive»: no se encontró trabajo del core que lo explique. Sobre una copia de la BD (60 tareas, 7 MB de `run_events`), `tasks.list()` tarda unos 3 ms y su JSON unos 6 ms; los escaneos de uso de Claude y Codex, 1–2 ms. «during idle» solo significa que ninguna etiqueta coincidió, y un proceso detenido con SIGSTOP 2.5 s produce el mismo aviso («2.5s during idle») sin ejecutar código. Coincide con el congelamiento de WSL del 27 (5 pipelines con `npm ci`, typecheck y jest con 31 workers cada uno; ApexFit b6fff57). Se añade al aviso el tiempo de CPU del core en ese tramo (`(cpu N.N s)`) para distinguir la próxima vez trabajo propio de un host sin CPU.

**Verificado:** tests nuevos `src/cli/supervisor-busy-core.test.ts` y `src/bun/orchestrator-chunk-db-error.test.ts` (ambos fallan sin el cambio) y el caso nuevo de `event-loop-lag.test.ts`; `bun run typecheck`. Tests afectados que no usan el puerto 4317 ni el home real: 138 de 139 pasan. Falla `manage.test.ts › harness shell-env…` al correr junto con `orchestrator-harness-fixes.test.ts` y otros (fuga de `AGETOR_CLAUDE_BIN=/bin/echo` entre archivos); falla igual en `main` sin estos cambios.

**No verificado:** el binario en uso no se recompiló ni reinició. No se corrió la suite completa.

**Pendientes:**
- Si un aviso futuro muestra CPU ≈ lag, buscar la ruta HTTP o el watcher responsable y etiquetarlo con `beginLagLabel`.
- Arreglar la fuga de entorno entre `orchestrator-harness-fixes.test.ts` y `manage.test.ts`.

## 2026-11-29 — Quitar la sección de JubarteAI del CLAUDE.md

**Contexto:** el `CLAUDE.md` heredado del upstream (commit `1498dda`, alamops) obligaba a cada agente a conectarse al MCP de JubarteAI y a llamar `search_knowledge` en cada turno. En este fork no hay cuenta ni servidor de JubarteAI, y la skill `jubarteai` ya se había dejado de versionar (`8fa8161`), así que la sección solo gastaba contexto y confundía a los agentes.

**Decisión:**
- [Miguel] Quitar la sección "JubarteAI Agent Identity" del `CLAUDE.md` y la entrada `/.jubarteai` del `.gitignore`. Se mantiene `/.codex/config.toml` ignorado. Las cadenas `jubarteai:` de los tests de `src/` son datos de ejemplo del upstream y se dejan para no divergir.
- [Miguel] La coordinación entre agentes la cubre Agetor (worktree por tarea, handoffs de pipelines) y la memoria del proyecto, esta bitácora y los ADRs.

**Verificado:** no quedan referencias en `CLAUDE.md` ni en `docs/architecture/`. Los planes viejos de `docs/plans/` citan ids de entradas de JubarteAI (`jubarte e100e031`, …) como historial y se dejan tal cual.

## 2026-11-29 — Cuotas de Copilot/Antigravity desde keyring y apertura de terminal en Linux

**Contexto:** los medidores de cuota de GitHub Copilot y Antigravity (`agy`) aparecían siempre sin login (`unavailable`) en Linux, y el botón «Open in Terminal» de un harness en Ajustes fallaba con 501.

**Causa raíz:**
- [Antigravity] En escritorios Linux con Secret Service (`org.freedesktop.secrets`), `copilot` guarda `lastLoggedInUser`/`loggedInUsers` en `$COPILOT_HOME/config.json` pero almacena el token OAuth en el keyring (`service="copilot-cli"`, `username="https://github.com:<login>"` o `:github`) sin escribir `authTokens`. `agy` hace lo mismo mediante `ChainedAuth` (`service="gemini"`, `username="antigravity"`, payload JSON compatible con `go-keyring-base64:`), sin crear `~/.gemini/antigravity-cli/antigravity-oauth-token`. Además, `secret-tool` no viene instalado por defecto en Ubuntu/GNOME, mientras que `python3-gi` (`gi.repository.Gio`) sí.
- [Antigravity] `POST /harnesses/:id/open-terminal` solo tenía ramas para `darwin` (`osascript`) y WSL (`wt.exe`). En Ubuntu 24.10+ `/usr/bin/x-terminal-emulator` enlaza directo a `/usr/bin/ptyxis`, que rechaza `-e` y exige `--new-window --`.

**Decisiones:**
- [Antigravity→MiguelRumbo] Añadir `src/bun/usage/linux-keyring.ts` para leer únicamente ítems ya desbloqueados de `org.freedesktop.secrets` por D-Bus (`python3` + `gi.repository.Gio`, con respaldo `secret-tool`), timeout de 3 s y cooldown ante fallos del bus, sin llamar nunca a `Unlock` para no abrir diálogos ni bloquear el poller. → `docs/architecture/harness-copilot.md`, `docs/architecture/harness-antigravity.md`.
- [Antigravity→MiguelRumbo] En `copilot-usage.ts`, resolver tokens de entorno (`COPILOT_GITHUB_TOKEN` > `GH_TOKEN` > `GITHUB_TOKEN`, descartando `ghp_`), `config.json` y el keyring acotado al `<login>` de `github.com` registrado en el `config.json` de ese harness. En `antigravity-usage.ts`, consultar el keyring solo para la cuenta principal sin `HOME` propio para evitar fugas entre cuentas.
- [Antigravity→MiguelRumbo] Añadir `src/bun/linux-terminal.ts` y conectarlo en `POST /harnesses/:id/open-terminal` cuando haya `DISPLAY` o `WAYLAND_DISPLAY`, respetando `$TERMINAL`, `xdg-terminal-exec`, `x-terminal-emulator` (resolviendo su symlink real) y los flags de cada emulador (`ptyxis`, `gnome-terminal`, `kgx`, `konsole`, `kitty`, `alacritty`, `wezterm`, `ghostty`, `xfce4-terminal`, `xterm`, …). → `docs/linux-port.md`.
- [MiguelRumbo] No detener ni recompilar el `agetor` actualmente en ejecución; dejar el PR listo para compilar y probar manualmente antes de aprobarlo.

**Verificado:** `bun run typecheck`; tests nuevos y afectados en `src/bun/usage/linux-keyring.test.ts`, `src/bun/usage/copilot-antigravity-usage.test.ts`, `src/bun/usage/poller.test.ts`, `src/bun/orchestrator-antigravity-quota.test.ts`, `src/bun/linux-terminal.test.ts`, `src/bun/terminal-launch.test.ts`, `src/bun/core-spawn-allowlist.test.ts`, `src/bun/claudemd-citations.test.ts` y `src/bun/route-policy.test.ts`.

**No verificado:** recompilación (`scripts/linux.sh build`) y prueba interactiva contra el core en ejecución (pendiente de prueba manual por Miguel antes de aprobar el PR).

## 2026-12-11 — Sincronización con el upstream (alamops/agetor, diciembre)

**Contexto:** el fork iba 146 commits detrás de `alamops/agetor` (base común `baaf699c`). El upstream movió SQLite a un worker, añadió revisiones de tareas y deltas, reescribió Antigravity sobre ACP y trajo Windows, dictado, Companion y una barra superior nueva. Se pidió traerlo todo en una rama aparte sin quitar nada del fork.

**Hecho:**
- merge de `upstream/main` en `chore/sync-upstream-2026-12` (sin PR), con 60 archivos en conflicto resueltos.
- telemetría de tokens llevada a la arquitectura nueva: `db-core/run-usage.ts`, columnas `usage_*` en `db-core/runs.ts`, `usage` en tareas y deltas, aviso de fin de ejecución en `db-async.ts`.
- migraciones del fork renumeradas a `100_run_usage` y `101_retain_run_usage`, con los ids viejos como alias.
- `i18n.ts` del core ya no abre `db.ts`: idioma en memoria, actualizado desde la ruta de preferencias.
- traducciones de la UI reaplicadas sobre los componentes rediseñados del upstream.
- build: `typecheck`, `vite build` y `build:cli` compilan en Linux.
- tests: los fallos que dejó el merge están corregidos; los demás coinciden con el upstream en este entorno, salvo 10 ligados a la decisión pendiente sobre el uso de Antigravity.
- docs: `docs/sync-upstream-pendientes.md` con 12 puntos por decidir.

**Decisiones:**
- [MiguelRumbo] Conservar la versión del fork en cada choque y no combinar funciones parecidas: quedan en `docs/sync-upstream-pendientes.md`.
- [Claude] Mantener activo el proveedor de uso de Antigravity del fork (endpoint de Google) hasta que decidas; el lector `agy` del upstream queda en `antigravity-usage-cli.ts`, sin conectar.
- [Claude] Aceptar el borrado de `UsagePopover`, `UsageMeter` y `PipelineBadge`: el upstream los reemplazó y ya no tienen dónde montarse.

**Descartado:**
- Rebase sobre el upstream: reescribiría la historia del fork; se siguió el merge de la sincronización anterior (`d9394e57`).

## 2026-12-11 — Propuestas de la sincronización aplicadas

**Contexto:** tras revisar `docs/sync-upstream-pendientes.md`, se pidió implementar sus propuestas en la misma rama (`chore/sync-upstream-2026-12`), sin PR.

**Hecho:**
- uso de Antigravity solo por `agy usage --json`, bajo demanda; fuera el proveedor que llamaba al endpoint de Google (puntos 1 y 2).
- tokens de Antigravity desde el `usage` de ACP (`antigravity-turn-usage.ts`) (punto 3).
- `busy_timeout`: se queda el del upstream; fuera la constante del fork y su prueba (punto 4).
- vista por pools de Antigravity en `AccountUsageRow` (punto 10).
- 144 textos nuevos traducidos y 18 claves sin uso quitadas de `es.ts` (punto 11).
- docs: `harness-antigravity.md`, `run-usage.md`, `persistence.md`, `linux-port.md` y el documento de pendientes.

**Decisiones:**
- [MiguelRumbo] Implementar las propuestas del documento de pendientes en la misma rama.
- [Claude] Los tokens de Antigravity se suman en memoria por ejecución, sin tabla nueva: un reinicio del core a mitad de una ejecución pierde los de esa ejecución.
- [Claude] Dejar en inglés los textos que arman funciones de `lib/` (acceso remoto, desvío de rama); la pasada fue sobre componentes.

**Descartado:**
- Guardar el `usage` de cada turno en `run_events`: cambiaría el contrato de eventos persistidos para un dato que ya llega al cerrar la ejecución.

## 2026-12-22 — Segunda sincronización con el upstream (v1.3.0)

**Contexto:** se pidió traer lo nuevo de `alamops/agetor` sobre la misma rama (`chore/sync-upstream-2026-12`), conservando los cambios del fork y sin PR.

**Hecho:**
- merge de 82 commits del upstream (`946b2e59` a `5fe63727`): agent hosts en lugar de tmux, gestor de extensiones de Claude, panel de tarea y diálogo de Git nuevos, app de Linux nativa.
- migraciones del fork renumeradas a `900_run_usage` y `901_retain_run_usage`, con alias de los ids viejos.
- bloqueo de Antigravity por cuota llevado a la cola de mensajes nueva.
- `scripts/linux.sh` ajustado a `artifacts-linux/` y probado de principio a fin con un codex de mentira.
- unos 640 textos nuevos traducidos y 42 claves sin uso quitadas.
- detalle, conflictos y pendientes (puntos 13 a 16) en `docs/sync-upstream-pendientes.md`.

**Decisiones:**
- [MiguelRumbo] Trabajar sobre la rama anterior, conservando sus funciones, sin PR.
- [Claude] Numerar las migraciones del fork desde 900, para que el upstream no vuelva a chocar con ellas.
- [Claude] Conservar el medidor de Copilot con una excepción acotada en la prueba del upstream que prohíbe leer credenciales (punto 13).
- [Claude] Aceptar la salida de `agetor attach` y de los arreglos ligados a tmux: su código ya no existe.

**Descartado:**
- Mantener tmux en el fork: obligaría a llevar aparte todo el arranque de agentes del upstream.

## 2026-12-21 — Adaptar la sincronización del upstream (v1.3.0)

**Contexto:** se pidió comparar la rama de sincronización con `main`, adaptarla y comprobar que todo siga funcionando. Plan: `docs/plans/2026-12-21-adaptar-sincronizacion-upstream.md`.

**Hecho:**
- `scripts/linux.sh`: reinstala dependencias, recompila al cambiar de commit y espera 15 s al parar.
- enlaces externos en pestaña del navegador; textos del tablero, panel de tarea e inicio en español.
- workflows de GitHub quitados.
- prueba con Claude Code real y datos desechables (ver `docs/linux-port.md`).

**Decisiones:**
- [MiguelRumbo] Arreglar, probar, copiar la base de datos y abrir PR a `main`.
- [MiguelRumbo] Perfiles de Antigravity en `yolo` tras migrar; `revisor-agy` se queda en Gemini.
- [MiguelRumbo] Quitar los workflows del upstream.
- [Claude] Cerrar los pendientes 13 y 15 dejando lo que había.
- [Claude] El 501 de enlaces se resuelve en un solo punto (`api.openExternal`).

**Pendientes:** textos en inglés restantes (punto 16), app nativa de Linux sin probar (punto 14), turno real de Antigravity y Codex.

**Aprendizaje:** antes de adoptar una sincronización, aplicar las migraciones a una copia de la base de datos real y comparar los datos: las pruebas no muestran que una migración cambie tus perfiles.

## 2026-12-21 — Instalación de la v1.3.0 y app de Linux desde el fork

**Hecho:** PR #15 fusionado e instalado (copia de la base de datos en `~/agetor-copia-2026-12-21`); 11 perfiles de Antigravity en `yolo`; ramas fusionadas borradas; app nativa compilada desde el fork.

**Decisiones:**
- [MiguelRumbo] Instalar la sincronización y limpiar las ramas sin uso.
- [Claude] La app del fork busca actualizaciones en las releases del fork, no en las del original.

**Aprendizaje:** `bun run build:linux` borra `artifacts-linux/`, incluido el binario `agetor` en uso.
