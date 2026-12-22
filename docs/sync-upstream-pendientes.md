# Sincronización con el upstream (diciembre 2026): pendientes

Rama `chore/sync-upstream-2026-12`, creada desde `main` del fork. Trae `main` de [alamops/agetor](https://github.com/alamops/agetor) (146 commits nuevos desde la base común `baaf699c`, del 19-11-2026) con un merge commit, como la sincronización anterior (`d9394e57`).

Regla que se siguió: **ninguna funcionalidad del fork se borró ni se reemplazó**. Cuando el upstream chocaba con algo del fork, se conservó lo del fork y se anotó aquí. Las funciones parecidas o duplicadas **no se combinaron**: quedan abajo como decisiones pendientes, con una propuesta.

## Qué trae el upstream

- SQLite en un hilo aparte (worker). `db.ts` queda como una capa fina sobre las fábricas de `src/bun/db-core/`. El código de producción usa `db-async.ts` (todo devuelve una promesa).
- Revisiones de tareas (migración `093_task_revs`) y la API de deltas `GET /tasks?delta=1`, con el evento `tasks-changed`.
- Antigravity reescrito sobre ACP (`agy acp`). El uso se lee solo con `agy usage --json`, bajo demanda, y nunca con un endpoint de Google.
- Soporte para Windows 11, dictado por voz (whisper), Companion (teléfono emparejado), barra superior nueva (`components/app-bar/`), rediseño de `TaskCard` y del formulario de lanzamiento, y mejoras de rendimiento.

## Decisiones pendientes (funciones parecidas, iguales o combinables)

El 2026-12-11 se aplicaron las propuestas 1, 2, 3, 4, 10 y 11; cada punto lo dice en su línea **Hecho**. Los puntos 5 a 9 y 12 no pedían cambios.

### 1. Uso (cuota) de Antigravity: proveedor del fork o lector `agy` del upstream

- **Archivos:** `src/bun/usage/antigravity-usage.ts` (fork, activo), `src/bun/usage/antigravity-usage-cli.ts` (upstream, conservado sin conectar), `src/shared/types.ts` (`USAGE_ON_DEMAND_KINDS`).
- **Fork:** llama directamente al endpoint de Cloud Code `retrieveUserQuotaSummary` con el token de `agy` (archivo o llavero de Linux) y lo consulta en el sondeo de fondo. Muestra los dos pools (Gemini y Claude/GPT-OSS) con ventana semanal y de 5 h.
- **Upstream:** quitó a propósito toda llamada a endpoints de Google, porque las peticiones hechas fuera de los servicios de Google pueden hacer que marquen la cuenta (términos de Google). Lee el uso solo con `agy usage --json` y solo bajo demanda (botón Actualizar, al abrir el panel de harnesses y al terminar cada turno).
- **Estado en la rama:** sigue activo el proveedor del fork. `USAGE_ON_DEMAND_KINDS` está vacío (el upstream tiene `antigravity`). El orquestador del upstream sigue pidiendo una lectura de uso al terminar cada turno de Antigravity (`refreshOne`, con el mínimo de frescura del sondeo), y ahora esa lectura pasa por el proveedor del fork. El nombre del plan que da la sesión ACP («Google AI Pro») solo lo usa el lector `agy`, así que no se ve.
- **Pruebas que fallan a propósito por esto (10):** 4 de `antigravity-no-usage-checks.test.ts`, 2 de `usage/poller.test.ts`, 3 de `components/app-bar/HarnessesPanel.test.tsx` (el panel ya no pide lecturas bajo demanda) y 1 de `orchestrator-antigravity-acp.test.ts` (el plan tras el turno).
- **Propuesta:** pasar al lector `agy` del upstream. Es la vía que respeta los términos de Google y no pide el token. Bastaría con cambiar el proveedor en `poller.ts`, poner `antigravity` en `USAGE_ON_DEMAND_KINDS` y adaptar el bloqueo por pools del orquestador (punto 2) al formato de medidores de `agy usage`. Las 10 pruebas pasarían a verde.
- **Hecho (2026-12-11):** el uso de Antigravity sale solo de `agy usage --json` y bajo demanda (`USAGE_ON_DEMAND_KINDS` = `antigravity`). Se borraron el proveedor del fork, `antigravity-usage-cli.ts` y su fixture; `linux-keyring.ts` se queda porque lo usa Copilot. Las 10 pruebas pasan.

### 2. Bloqueo de turnos de Antigravity por cuota agotada

- **Archivo:** `src/bun/orchestrator.ts` (`antigravityQuotaError`, y sus llamadas en `startTaskInner`, `sendInput`, `sendAntigravityTurn` y `drainAntigravityQueue`).
- **Fork:** antes de iniciar un turno mira la última foto de cuota del harness y lo rechaza si el pool del modelo está agotado. Se conservó y se pasó a `async` (ahora lee la base de datos por el worker).
- **Upstream:** no tiene bloqueo por cuota para Antigravity (no está en `HARNESS_STACK_KINDS`).
- **Propuesta:** mantenerlo, pero si se adopta el punto 1, comprobar que los ids de medidor que devuelve `agy usage --json` coinciden con `ANTIGRAVITY_QUOTA_POOLS`. Con lectura bajo demanda la foto puede estar más vieja, y `HARNESS_QUOTA_STALE_MS` ya deja pasar el turno en ese caso.
- **Hecho (2026-12-11):** los ids de `agy usage --json` (`gemini-weekly`, `gemini-5h`, `3p-weekly`, `3p-5h`) coinciden con `ANTIGRAVITY_QUOTA_POOLS`, así que el bloqueo funciona sin cambios. Sus pruebas se reescribieron sobre medidores con ese formato.

### 3. Telemetría de tokens de Antigravity

- **Archivo:** `src/bun/usage-telemetry.ts`.
- **Fork:** leía los tokens del log de `agy -p` (`antigravity-tmux.ts`).
- **Upstream:** ese driver ya no existe. Con ACP no hay log en disco. La respuesta de `session/prompt` trae un campo `usage`.
- **Estado en la rama:** una ejecución de Antigravity guarda una fila con contadores nulos, como cuando falta el log. La prueba `usage-telemetry.test.ts` se ajustó a eso.
- **Propuesta:** que el driver ACP (`antigravity-acp.ts`) entregue el `usage` del turno y que la telemetría lo guarde. Es trabajo nuevo, no una sincronización.
- **Hecho (2026-12-11):** `antigravity-acp.ts` entrega el `usage` de cada respuesta de `session/prompt` a `antigravity-turn-usage.ts` (suma en memoria por ejecución) y `usage-telemetry.ts` lo guarda al terminar. Si el core se reinicia a mitad de una ejecución, se pierden los tokens de esa ejecución.

### 4. Tiempo de espera de SQLite (`busy_timeout`)

- **Archivos:** `src/bun/db.ts` (`SQLITE_BUSY_TIMEOUT_MS`, fork) y `src/bun/db-core/connection.ts` (`applyConnectionPragmas`, upstream).
- **Fork:** ponía 5 s de espera en la conexión de `db.ts`.
- **Upstream:** pone los mismos 5 s en toda conexión, y en producción la única conexión es la del worker. El `db.ts` del hilo principal baja a 100 ms tras migrar.
- **Estado en la rama:** la constante del fork (`SQLITE_BUSY_TIMEOUT_MS`, la usa `db-busy-timeout.test.ts`) se movió a `db-core/connection.ts` como valor por defecto de `applyConnectionPragmas`; `db.ts` y `db-async.ts` la reexportan.
- **Propuesta:** quitar la constante y su prueba cuando convenga, porque el upstream ya cubre el caso.
- **Hecho (2026-12-11):** se quitó la constante del fork y `db-busy-timeout.test.ts`; `db.ts` y `db-core/connection.ts` quedan como en el upstream (más el `runUsage` del fork).

### 5. Error de base de datos al guardar un trozo de salida

- **Archivos:** `src/bun/orchestrator.ts` (manejador de trozos), `src/bun/orchestrator-chunk-db-error.test.ts`.
- **Fork:** atrapaba `SQLiteError` y lo registraba para no tumbar el core.
- **Upstream:** el guardado es asíncrono y `queueRunChunkWork` atrapa cualquier error con `console.warn`, así que el core tampoco cae.
- **Estado en la rama:** se tomó la versión del upstream (cubre el mismo caso). La prueba del fork se conservó y ahora comprueba el `console.warn`.
- **Propuesta:** nada más que hacer; se puede borrar esta entrada tras revisarla.

### 6. Credenciales de Claude fuera de macOS

- **Archivo:** `src/bun/usage/creds.ts`.
- **Fork:** fuera de macOS lee `<HOME>/.claude/.credentials.json`, respetando un `HOME` del harness.
- **Upstream:** lo mismo, solo para Windows (`%USERPROFILE%`).
- **Estado en la rama:** quedó la rama del fork, que cubre también Windows. Se quitó la línea del upstream porque ya no se alcanzaba y TypeScript la marcaba como error.

### 7. Abrir una terminal desde la UI

- **Archivo:** `src/bun/server.ts` (ruta `open-terminal` del harness).
- **Fork:** WSL (Windows Terminal con `wsl.exe`) y Linux nativo (`linux-terminal.ts`).
- **Upstream:** Windows nativo (`spawnWindowsTerminal`).
- **Estado en la rama:** están las tres ramas: primero WSL, luego Linux y después Windows o macOS. El mensaje 501 ahora nombra macOS, Windows y Linux.

### 8. Handoffs en harnesses que mandan la salida a trozos

- **Archivos:** `src/shared/pipeline.ts`, `src/bun/pipeline-runner-handoff-locator.test.ts`.
- **Fork:** unía los trozos sin salto de línea para no romper el bloque `<handoff>` en Gemini y Antigravity.
- **Upstream:** con ACP, Antigravity guarda un mensaje por fila, así que sacó a Antigravity de `HANDOFF_DELTA_STREAM_KINDS` (queda solo Gemini).
- **Estado en la rama:** el arreglo del fork sigue vigente para Gemini. Se quitó de la prueba la expectativa de Antigravity.

### 9. Aviso de telemetría cuando una ejecución termina

- **Archivo:** `src/bun/db-async.ts` (`setRunSettledListener`).
- **Fork:** `runs.update` de `db.ts` avisaba al pasar de `running` a otro estado.
- **Upstream:** `runs.update` corre en el worker, donde no está el orquestador.
- **Estado en la rama:** el aviso salta en la fachada `db-async.ts` tras cada `runs.update` que escribe un estado distinto de `running`. Puede repetirse para una ejecución ya terminada; no pasa nada porque `runUsage.replace` sustituye las filas. Un `runs.update` hecho directamente con `db.ts` (solo pruebas) ya no lo dispara.

### 10. Popover de uso

- **Archivos:** `src/mainview/components/usage/UsagePopover.tsx` y `UsageMeter.tsx`, y `components/pipelines/PipelineBadge.tsx` (borrados por el upstream; el fork tenía sus textos traducidos).
- **Fork:** mostraba Antigravity por pools, con «% restante» y los modelos de cada pool.
- **Upstream:** borró el popover al estrenar la barra superior. Ahora cada medidor sale en `components/app-bar/AccountUsageRow.tsx` como «etiqueta · alcance» con su porcentaje usado.
- **Estado en la rama:** se aceptó el borrado (el archivo ya no tiene dónde montarse). Los medidores de Copilot y Antigravity siguen llegando y se ven en la fila genérica.
- **Propuesta:** si quieres la vista por pools, llevar `UsageWindow` a `AccountUsageRow` para `kind === "antigravity"`.
- **Hecho (2026-12-11):** `AccountUsageRow` agrupa los medidores de Antigravity por pool (Gemini, Claude / GPT-OSS) y muestra el «% disponible» de cada ventana. Un medidor que no encaja en ningún pool se ve en el formato genérico.

### 11. Traducción de la interfaz

- **Fork:** `t("texto en inglés")` con `src/mainview/lib/i18n/es.ts`.
- **Upstream:** rediseñó muchos componentes (`TaskCard` se dividió en `TaskCardActions`, `TaskCardMeta` y `TaskCardStatus`; formulario de lanzamiento con `WorkspaceSection` y `LaunchFooter`; Ajustes con `SettingsGroup`; barra superior nueva).
- **Estado en la rama:** en los 33 archivos con conflicto se tomó la estructura del upstream y se volvió a envolver con `t()` cada texto que el fork ya traducía. Los textos de componentes nuevos del upstream siguen en inglés. Algunas claves de `es.ts` ya no se usan.
- **Propuesta:** otra pasada de traducción sobre los componentes nuevos (`components/app-bar/`, `TaskCard*`, `WorkspaceSection`, `LaunchFooter`, dictado, Companion) y limpiar las claves sin uso.
- **Hecho (2026-12-11):** 144 textos nuevos traducidos (barra superior, dictado, tarjeta de tarea, lanzamiento, acceso remoto, comportamiento de harnesses, Antigravity) y 18 claves sin uso quitadas de `es.ts`. Quedan en inglés los textos que arman funciones de `lib/` (estados de dispositivos y registro de acceso remoto, títulos de desvío de rama).

### 12. Idioma del core (`ct()`)

- **Archivo:** `src/bun/i18n.ts`.
- **Fork:** leía la preferencia `locale` de `db.ts` en cada traducción.
- **Upstream:** prohíbe abrir `db.ts` en el código de producción (`db-import-guard.test.ts`), porque sería una segunda conexión en el hilo principal.
- **Estado en la rama:** el idioma se guarda en memoria. Se actualiza al guardar la preferencia desde Ajustes (`setCoreLocale` en la ruta `/preferences/:key`) y se relee en segundo plano por `db-async.ts` si tiene más de 5 s. Justo al arrancar el core, la primera línea puede salir en inglés hasta que termina esa lectura.
- **Propuesta:** nada más que hacer, salvo que notes textos en inglés al arrancar.

## Conflictos donde se conservó la versión del fork

- `src/shared/types.ts`: `USAGE_SUPPORTED_KINDS` del fork (con `copilot` y `antigravity`) y los tipos de telemetría (`RunUsage`, `TaskUsageSummary`, `UsageQuery`, `UsageReport`, evento `usage.updated`) junto a los nuevos del upstream (`tasks-changed`, `TmuxPromptAnswerBody`).
- **Migraciones del fork renumeradas:** `093_run_usage` pasa a `100_run_usage` y `094_retain_run_usage` a `101_retain_run_usage`, porque el upstream ocupó del 093 al 099. Los ids viejos (`087_run_usage`, `093_run_usage` y `094_retain_run_usage`) quedan como alias, así que tu base de datos actual no las vuelve a aplicar. También se renombraron los `down/`.
- **Telemetría de tokens llevada a la arquitectura nueva:** `db-core/run-usage.ts` (antes en `db.ts`) se registra como módulo `runUsage`. `db-core/runs.ts` guarda las columnas `usage_*` y añade `usage` a cada ejecución. `db-core/tasks.ts` y `ops/delta-ops.ts` añaden `usage` a cada tarea, y `replace` avisa a las revisiones de tareas para que el tablero se actualice. `usage-telemetry.ts`, la ruta `/run-usage` y `/tasks/:id/pipeline` pasaron a `await`.
- `src/bun/orchestrator.ts`: traducción de líneas de estado (`ct()` en `saveAndEmit`), recogida de uso al bloquear, al pausar y al dejar huérfana una ejecución, y aviso al terminar un subagente (`setSubagentSettleHook` con `runId`).
- `src/bun/server.ts`: traducción de `{ error }` en `json()`, combinada con el tipo `NotPromise` del upstream.
- `src/bun/codex-tmux.ts`: el `3<&0` para Linux, sobre el comando nuevo del upstream (que carga un archivo de entorno).
- `src/bun/event-loop-lag.ts`: la línea de aviso lleva el CPU del core (fork) y el detalle JSON (upstream).
- CLI: traducciones `ct()` del fork sobre el código nuevo del upstream (`shellArgv`, Companion, `WorktreeTeardownResult`) y `getRunUsage` en `api-client.ts`.
- `README.md` y `docs/architecture/`: textos del fork (port a Linux, telemetría, mensajes fijos) junto a los del upstream.

## Compilación y pruebas

- `bun run typecheck`, `vite build` y `bun run build:cli` (Linux x64): sin errores.
- Suite completa (`bun scripts/test-ci.ts --workers 4`) en este contenedor de Linux, ejecutado como root. Cada archivo que falló se volvió a correr solo, en la rama y en el `main` del upstream:
  - **Fallos del merge, corregidos:** `dictation-fields.test.ts` (3, buscaban textos sin `t()`), `db-async.test.ts` (faltaba reexportar `SQLITE_BUSY_TIMEOUT_MS`), `db-import-guard.test.ts` (`i18n.ts` importaba `db.ts`, punto 12) y `task-revs-triggers.test.ts` (no contaba las migraciones 100 y 101).
  - **Fallos a propósito por el punto 1:** los 10 que se listan allí.
  - **Fallos que también da el upstream en este mismo entorno** (root, variables `AWS_*` puestas, sin el ayudante de macOS): `task-dir-fs`, `core-file-read`, `files-preview-endpoint`, `harness-stacks`, `harness-mirror`, `harness-session-transfer`, `harness-file-transfer`, `orchestrator-ops-worker`, `worktree-multi-repo-safety`, `db-rpc-worker`, `bundle-endpoint`, `tar-read`, `ref-tree`, `fake-serve`, `orchestrator-harness-swap`, `orchestrator-pipeline-mcp` y las pruebas de `remote/` (`session`, `gateway`, `link-gating`, `pairing`, `idempotency`, `handoff`). Con el mismo número de fallos en los dos, o menos en la rama (`caller-fs`: 0 contra 21 del upstream, por el arreglo del fork).
- **Tras aplicar las propuestas (2026-12-11):** `typecheck`, `vite build` y `build:cli` sin errores. Suite completa: 17 878 pruebas pasan y fallan 94, todas en los archivos de la lista del upstream de arriba. Los 10 fallos del punto 1 pasan. Un fallo nuevo (`issue-thread-endpoint`, error en español cuando corre en el mismo lote que `i18n.test.ts`) se arregló: la prueba ahora devuelve el idioma del core a inglés al terminar.
- No se probó: la app de escritorio (Electrobun) ni nada de macOS o Windows, ni los harnesses reales (solo los stubs de las pruebas).

## Segunda sincronización (2026-12-22)

Sobre la misma rama. Trae 82 commits nuevos del upstream (desde `946b2e59` hasta `5fe63727`, versión 1.3.0 y lo posterior) con otro merge commit. `main` del fork no tenía nada que la rama no tuviera ya.

### Qué trae

- **Sin tmux.** Cada agente corre en un proceso propio (*agent host*) que sobrevive a cerrar, actualizar o reiniciar Agetor. Claude Code va por el Agent SDK. Los mensajes en espera se guardan en la base de datos (`queued_inputs`).
- **Gestor de extensiones de Claude:** servidores MCP, plugins, skills, reglas, hooks y ajustes desde la interfaz.
- **Panel de tarea rediseñado** (pestañas, barra «Waiting for you», pestaña de cambios) y **diálogo de Git** convertido en espacio de trabajo, con revisión de PR y respuesta a comentarios por un agente.
- **App de escritorio para Linux** (x64 y arm64), bienvenida nueva con guía de seis pasos, harness experimental Rovo, guía para arreglar credenciales de Git, mantener el equipo despierto y mejoras del dictado.
- Arreglos: congelamientos del core, mensajes a Claude atascados en «Sending», reconexiones repetidas y Git en volúmenes externos.

### Conflictos y cómo quedaron

- **Migraciones del fork:** el upstream volvió a ocupar los números 100 y 101. Las del fork pasan a `900_run_usage` y `901_retain_run_usage`, lejos de su numeración, con los ids viejos como alias. Probado con una base de `main` y otra de la rama anterior: las dos se actualizan y conservan la telemetría.
- **`orchestrator.ts`:** se conserva la traducción de líneas de estado, la recogida de tokens y el bloqueo de Antigravity por cuota. El bloqueo se llevó a la cola nueva: un mensaje rechazado vuelve a la lista de pendientes.
- **`server.ts`:** el lanzador de terminal del fork (WSL y Linux, con el caso de `ptyxis`) va primero y el del upstream queda detrás.
- **`event-loop-lag.ts`:** la línea de aviso lleva el CPU (fork) y la evidencia nueva (upstream).
- **`.claude/settings.json`:** los plugins de dev-stack siguen, junto a los ajustes nuevos del upstream.
- **Interfaz:** se tomó el diseño nuevo del upstream y se volvieron a envolver los textos con `t()`. Se añadieron unas 640 traducciones y se quitaron 42 claves sin uso. El fondo de los mensajes fijos se conserva.
- **`scripts/linux.sh`:** el binario ahora sale en `artifacts-linux/`; el script no arrancaba hasta ajustarlo.
- **Prueba `task-dir-realpath-guard`:** se añadió `linux-terminal.ts` a su lista, porque resuelve la ruta del emulador de terminal y no la carpeta de una tarea.

### Qué desapareció con el upstream

El código donde vivían estas piezas ya no existe, así que no había dónde conservarlas:

- **`agetor attach` y abrir la sesión tmux** (con sus traducciones): ya no hay sesión tmux a la que conectarse.
- **Arreglo de codex en Linux (`3<&0`)** y **arreglo de credenciales de Claude (`creds.ts`)**: los dos problemas desaparecen con el diseño nuevo.
- **Medidor de uso de Cursor**: era del upstream, que lo quitó porque leía una cookie del navegador.

### Decisiones pendientes

#### 13. Medidor de cuota de Copilot

- **Fork:** `copilot-usage.ts` pregunta la cuota a GitHub con el token que guardó Copilot CLI.
- **Upstream:** prohíbe leer credenciales o abrir conexiones para medir el uso, y una prueba lo comprueba (`usage-sources.test.ts`).
- **Estado en la rama:** el medidor sigue activo. La prueba tiene una excepción solo para ese archivo (`FORK_NETWORK_FILES`).
- **Propuesta:** dejarlo. Copilot CLI no ofrece otra forma de ver la cuota.

- **Hecho (2026-12-21):** se deja el medidor.

#### 14. Dos formas de usar Agetor en Linux

- **Fork:** `scripts/linux.sh` (core + navegador). Probado en esta sincronización.
- **Upstream:** app nativa (`bun run build:linux`, [architecture/linux.md](architecture/linux.md)). Sin probar aquí.
- **Propuesta:** probar la app nativa en tu equipo antes de decidir si reemplaza al script. Mientras tanto conviven, pero no deben correr a la vez sobre `~/.agetor`.

#### 15. Dos lanzadores de terminal en Linux

- El del fork (`linux-terminal.ts`) y el nuevo del upstream hacen casi lo mismo. Se usa el del fork porque entiende `ptyxis` (Ubuntu 24.10 en adelante).
- **Propuesta:** quedarse con uno cuando el del upstream cubra ese caso.

- **Hecho (2026-12-21):** se deja el lanzador del fork.

#### 16. Textos que siguen en inglés

- Quedan en inglés frases armadas por partes, buena parte de la salida nueva del CLI y el aviso «reconnected to the agent host after agetor restart».
- **Propuesta:** otra pasada de traducción cuando te estorben.

- **Avance (2026-12-21):** traducidos el tablero, el panel de tarea, las tarjetas y el inicio. Quedan Ajustes, el diálogo de Git, la barra de cuentas, Pipelines, el gestor de extensiones, los estados de la pestaña Runs y algunos textos sueltos («1 tasks», «Select projects…», «drifted»).

### Cambios al adoptar (2026-12-21)

- La migración `098` pasa los perfiles de Antigravity en `auto` a `ask`; se vuelven a poner en `yolo` a mano (ver el plan).
- Se quitaron los 4 workflows. En la próxima sincronización darán conflicto modificado/borrado: volver a borrarlos.

### Compilación y pruebas

- `bun run typecheck`, `bun run lint:async`, `vite build` y `bun run build:cli` (Linux x64): sin errores.
- Suite completa (990 archivos) en un contenedor de Linux, ejecutada como root. Cada archivo que falló se volvió a correr solo, en la rama y en el `main` del upstream:
  - **Fallos del merge, corregidos:** migraciones, `no-tmux`, `usage-sources`, `usage/poller` y `task-dir-realpath-guard`.
  - **Fallos que da igual el upstream en este mismo entorno** (36 archivos, las mismas pruebas): los de `task-dir-fs`, `core-file-read`, `harness-mirror*`, `harness-*-transfer`, `claude-ext/*`, `claude-trust.git`, `orchestrator-ops-worker`, `worktree-multi-repo-safety`, `remote/*`, `host/process-tree`, `host/launcher` y otros sueltos. La causa probable es correr como root y dentro de un contenedor; no se aisló una por una.
  - **Inestables en los dos lados:** `fixtures/opencode/fake-serve`. `fx-acp-host` falló una vez con la máquina cargada y pasó en las repeticiones.
- `scripts/linux.sh` de principio a fin con un `codex` de mentira: ver [linux-port.md](linux-port.md).
- No se probó: la interfaz en un navegador, la app de escritorio, nada de macOS o Windows, ni los agentes reales.

## Cómo quitar la sincronización

La rama no toca `main`. Si no te convence, basta con borrar la rama `chore/sync-upstream-2026-12`.
