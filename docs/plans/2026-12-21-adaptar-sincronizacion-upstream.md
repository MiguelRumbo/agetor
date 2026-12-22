# Adaptar la sincronización del upstream (v1.3.0) al fork de Linux

> Ejecución: `metodo:implementador` (Sonnet) por tarea; el hilo principal integra, repite los tests y commitea. Los subagentes no commitean.

**Meta:** dejar `chore/sync-upstream-2026-12` lista para usarse en Linux, probada con Claude real, y abrir PR a `main`.
**Diseño de partida:** `docs/sync-upstream-pendientes.md`, `docs/linux-port.md`.
**Estado previo verificado:** typecheck, `lint:async`, `vite build` y `build:cli:linux` pasan. Suite: 23890 pasan y 218 fallan, los mismos que en el upstream. Las migraciones aplican sobre una copia de la BD real.

**Decisiones [Miguel]:** arreglar en esta rama; probar con Claude real sobre datos desechables; copiar la BD antes de adoptar; PR a `main`; los 11 perfiles de Antigravity en `yolo` tras migrar (dato, no código); `revisor-agy` se queda en Gemini; quitar los 4 workflows.

**Límites:** no tocar `~/.agetor` hasta la adopción. Sin dependencias nuevas. Comentarios en modo `completos`. Commits convencionales, uno por tarea.

## Tareas

Orden: 1, 2, 3 y 4 en paralelo (no comparten archivos); 5 al final.

### 1. `scripts/linux.sh`: build, start y stop
`A0 R1 I0 C1 V2 = 5`, medio. Contrato: ninguno. Archivo: `scripts/linux.sh`.

- [ ] Tras `BIN=` (línea 39), añadir `BUILD_STAMP="$REPO_ROOT/artifacts-linux/.built-commit"` y la función `head_commit()`: `git -C "$REPO_ROOT" rev-parse HEAD 2>/dev/null || true`.
- [ ] `do_build` (línea 52): ejecutar `bun install` siempre, sin mirar `node_modules`. Como **último** paso, antes del `grn`, `head_commit > "$BUILD_STAMP"`: un build fallido no deja sello.
- [ ] `do_start` (línea 113): compilar también si `"$(cat "$BUILD_STAMP" 2>/dev/null)" != "$(head_commit)"`. Los cambios sin commit no se detectan; decirlo en el comentario (para eso está `build`).
- [ ] `stop_one` (línea 82): `seq 1 25` → `seq 1 75` (15 s). Comentar el porqué: el apagado espera hasta 3 s de congelado, 5 s de extensiones y 5 s de cierre de la BD (`src/bun/quit-budget.ts`).
- [ ] Actualizar la ayuda de cabecera (líneas 10-11).

**Verificar:** `bash -n scripts/linux.sh`. Con las variables de V1: `start` sin sello compila; un segundo `stop` + `start` no compila; `echo x > artifacts-linux/.built-commit` y `start` recompila.
Commit: `fix(linux): reinstalar, recompilar al cambiar de commit y esperar el apagado`

### 2. Enlaces externos en el navegador
`A1 R1 I1 C1 V1 = 6`, medio. Contrato: `api.openExternal` conserva su firma. Archivos: `src/mainview/lib/api.ts`, `src/mainview/lib/api-open-external.test.ts` (nuevo), `e2e/fx-recovery.spec.ts`.

Se arregla en `api.ts:2569`, el único punto por el que pasan los ~40 llamadores; no se toca ninguno.

- [ ] **Test primero**, con `fetch` y `globalThis.window` simulados y restaurados en `afterEach` (patrón de `api-native-dialog.test.ts`). Casos, en este orden porque el módulo recuerda el primer 501:
  1. 200 `{opened:true}`: no llama a `window.open`.
  2. Error 500: se propaga y no abre nada.
  3. 501 con `https://example.com/`: llama a `window.open(url, "_blank")`, deja `opener` en `null` y devuelve `{opened:true, url}`.
  4. Siguiente llamada: abre **sin** `fetch` y de forma síncrona (comprobar `window.open` antes del `await`).
  5. `window.open` devuelve `null`: rechaza con el mensaje de abajo.
  6. `javascript:alert(1)` y `file:///etc/passwd`: rechazan y nunca llaman a `window.open`.
  7. `mailto:a@b.c`: asigna `window.location.href` y no abre pestaña.
- [ ] Función privada `openInTab(url: string): { opened: boolean; url: string }`: valida `/^(https?|mailto):/i` (igual que `server.ts:8326`; aquí es obligatorio, porque tras el primer 501 ya no pasa por el core). `mailto:` va por `window.location.href`; el resto, por `window.open`.
  - No usar la opción `"noopener"`: hace que `window.open` devuelva siempre `null` y no se sabría si hubo bloqueo. Poner `w.opener = null` justo después de abrir.
  - Bloqueado: `throw new Error(t("The browser blocked the new tab. Allow pop-ups for this page and try again."))`. Se lanza, no se devuelve `opened:false`, porque la mayoría de llamadores solo miran `.catch`. `t` se importa de `"./i18n"`.
- [ ] `openExternal` pasa a `async`. Variable de módulo `let noNativeOpener = false`; si es `true`, `return openInTab(url)` antes de cualquier `await`. Si `j()` lanza `ApiError` con `status === 501`, ponerla a `true` y abrir en pestaña. Motivo, en el comentario: el permiso del clic caduca a los pocos segundos y con el core ocupado el primer `await` puede agotarlo.
- [ ] `e2e/fx-recovery.spec.ts:576-589` espera hoy el aviso «not available in headless mode». Cambiarlo: `const popup = page.waitForEvent("popup")` antes del clic, `await popup` en lugar de la línea 588, y ajustar el comentario.

**Verificar:** `bun test src/mainview/lib/api-open-external.test.ts src/mainview/components/claude-ext src/mainview/components/kanban/ClaudeExtNotice.test.tsx src/bun/open-external.test.ts` y `bun run typecheck`.
**Límite conocido:** si se bloquea la pestaña, los botones de `GitHubDialog` y `GitHubSetupDialog` que no tienen `.catch` no muestran aviso propio; queda el del navegador.
Commit: `fix(ui): abrir enlaces externos en pestaña cuando no hay puente nativo`

### 3. Traducciones que faltan
`A1 R0 I0 C0 V1 = 2`, hilo principal. Archivos: `src/mainview/components/ui/confirm.tsx`, `src/mainview/lib/i18n/es.ts`, `src/mainview/lib/i18n/index.test.ts`.

- [ ] **Corrección al encargo:** «Delete?» solo aparece en un comentario de ejemplo (`confirm.tsx:36`), no en pantalla: no se añade clave. El texto sin traducir de ese archivo es el botón de la línea 126: `"Confirm"` → `t("Confirm")`.
- [ ] Claves nuevas en `es.ts`, las dos de `WorktreeOptions` junto a la línea 464:
  - `"Confirm": "Confirmar"`
  - `"The project's current branch when the task starts": "La rama actual del proyecto al iniciar la tarea"`
  - `"current branch": "rama actual"`
  - `"The browser blocked the new tab. Allow pop-ups for this page and try again.": "El navegador bloqueó la pestaña nueva. Permite las ventanas emergentes de esta página y vuelve a intentarlo."` (la usa la tarea 2)
- [ ] En el test «con idioma español», añadir `expect(m.t("Confirm")).toBe("Confirmar")` y `expect(m.t("current branch")).toBe("rama actual")`.

**Verificar:** `bun test src/mainview/lib/i18n src/mainview/components/kanban/WorktreeOptions.test.tsx` y typecheck.
Commit: `fix(i18n): traducir confirmar y rama actual`

### 4. Quitar los 4 workflows
`A1 R1 I0 C1 V0 = 4`, ligero (Sonnet por decisión del usuario). Archivos: `.github/workflows/{ci,packaged-host,release-linux,release-windows}.yml` (borrar), `scripts/test-ci.test.ts`, `src/bun/no-tmux.test.ts`. `.github/FUNDING.yml` se queda: `no-tmux.test.ts` recorre `.github` y fallaría sin la carpeta.

- [ ] `scripts/test-ci.test.ts:162`: `const limit = 240_000;`, con un comentario: era el `--unit-timeout-ms` de `ci.yml`, que el fork no usa. La prueba se conserva.
- [ ] `scripts/test-ci.test.ts:255-333`: borrar el bloque «the workflow itself» entero (tipos, `CI_YML`, `nativeJobProblems` y su `describe`). Los imports siguen en uso.
- [ ] `src/bun/no-tmux.test.ts:205`: borrar esa aserción. Las líneas 320-322 se quedan: pasan texto, no leen el archivo.
- [ ] No tocar: `scripts/release.ts:236-252` (solo nombra los workflows al publicar, y el fork no publica), los comentarios de `test-ci.ts`, `linux-smoke.ts` y `lint-async-config.test.ts`, ni `github*.test.ts` (datos de ejemplo).

**Verificar:** `bun test ./scripts/test-ci.test.ts src/bun/no-tmux.test.ts`; `rg -n 'read.*\.github/workflows|CI_YML' scripts src` sin resultados.
Commit: `chore(ci): quitar los workflows del upstream`

### 5. Documentación
`A1 R0 I0 C1 V0 = 2`, hilo principal, después de V1-V3 para anotar resultados reales. Archivos: `docs/linux-port.md`, `docs/sync-upstream-pendientes.md`, `docs/BITACORA.md`.

- [ ] `linux-port.md`: líneas 27-31 (`build` instala siempre, `start` recompila al cambiar de commit, `stop` espera 15 s); nuevo apartado en «Arreglos hechos» sobre los enlaces externos (síntoma, causa, arreglo); fila de `/updates/status` con los pasos de adopción; tabla de verificación con V1-V3; quitar «Probar con Claude Code real» de «Siguientes pasos» si V2 pasa; en «Lo que se rompe en macOS», que ya no hay CI ni releases (`architecture/linux.md` y `windows.md` siguen describiendo los workflows del upstream).
- [ ] `sync-upstream-pendientes.md`: línea **Hecho** en 13 (se deja el medidor, con su excepción en la prueba) y 15 (se deja el lanzador del fork, que entiende `ptyxis`). 14 y 16 siguen abiertos. Quitar de «No se probó» lo que V1-V3 cubran. Aviso para la próxima sincronización: los workflows darán conflicto modificado/borrado; volver a borrarlos.
- [ ] `BITACORA.md`: entrada nueva al final con las decisiones de arriba como `[Miguel]`; `[Claude]` para 13, 15 y el arreglo único en `api.ts`; pendientes y consumo.

Commit: `docs(sync): cerrar pendientes de la sincronización`

## Verificación (hilo principal)

- [ ] **V1. Entorno desechable.** Desde el worktree: `export AGETOR_DATA_DIR=$(mktemp -d) AGETOR_API_PORT=4399`, un repo git temporal con un commit y `scripts/linux.sh start`. Si la UI real ocupa `:5173`, no pararla: exportar además `AGETOR_DEV_ORIGIN_PORT=5174` antes de `start`, servir con `bunx vite preview --port 5174 --strictPort --host 127.0.0.1` y abrir `http://localhost:5174/#api=4399&token=<linux-run/token>`.
- [ ] **V2. Turno real de Claude** con `A=$PWD/artifacts-linux/agetor-linux-x64`: `$A add --title prueba --prompt "…" --agent claude-code --workdir <repo> --start`. Pedir que pregunte algo y edite un archivo. Comprobar tarjeta de pregunta, respuesta, diff, paso a Review y un segundo mensaje. Reiniciar el core a mitad de un turno: debe reconectar. Usa la cuenta y la cuota reales de Claude y deja su transcripción en `~/.claude`.
- [ ] **V3. UI con Playwright:** tablero, panel de tarea, Ajustes y diálogo de confirmación en español; consola sin errores; un enlace externo abre pestaña y con pop-ups bloqueados sale el aviso.
- [ ] **V4. Perfil:** `$A profile add prueba --harness antigravity --model gemini-4-neon`, `$A profile edit prueba --mode yolo` y `$A profile show prueba` muestra `yolo`.
- [ ] **V5. Cierre:** borrar la tarea (los agentes sobreviven a `stop`), `scripts/linux.sh stop` termina en menos de 15 s y `core.log` registra `shutting down (SIGTERM)`. Borrar los temporales.
- [ ] **V6.** `bun run typecheck`, `bun run lint:async` y `bun scripts/test-ci.ts`: ningún fallo fuera de los 218 conocidos. Después, push y PR a `main` del fork.

## Adopción (tras fusionar, en `~/Documentos/agetor`)

1. Sin tareas en ejecución (`agetor ls`), parar **con el script viejo, antes del pull**: `scripts/linux.sh stop`. Comprobar que no queda ningún `agetor … __daemon`.
2. Copia: `B=~/agetor-copia-$(date +%F); mkdir "$B"; cp -a ~/.agetor/agetor.sqlite* "$B"/; git rev-parse HEAD > "$B/commit"; readlink ~/.local/bin/agetor > "$B/enlace"`.
3. `git switch main && git pull --ff-only && scripts/linux.sh build && scripts/linux.sh start`. Abrir la UI y comprobar tareas y perfiles.
4. `ln -sfn "$PWD/artifacts-linux/agetor-linux-x64" ~/.local/bin/agetor`. No borrar `artifacts/`: ahí queda el binario viejo.
5. Perfiles en `yolo`. El CLI llega a `PATCH /agent-profiles/:id` (`route-policy.ts:415`, `agent-profile.ts:73`):
   ```bash
   ids=$(bun -e 'const ls=c=>Bun.$`agetor ${c} ls --json`.json(); const h=await ls("harness"), p=await ls("profile"); const agy=new Set(h.harnesses.filter(x=>x.kind==="antigravity").map(x=>x.id)); console.log(p.filter(x=>agy.has(x.harness)).map(x=>x.id).join("\n"))')
   echo "$ids" | wc -l    # debe dar 11; si no, parar y revisar
   for id in $ids; do agetor profile edit "$id" --mode yolo; done
   agetor profile ls      # los 11 con mode yolo; revisor-agy con un modelo Gemini
   ```
   Alcance: vale para tareas nuevas o que aún no han corrido. Las sueltas pasan a `ask` y las copias congeladas de tareas y pipelines ya lanzados no se reescriben (`098_antigravity_acp.sql:23`).

**Volver atrás:** `scripts/linux.sh stop`; `rm -f ~/.agetor/agetor.sqlite{,-wal,-shm}`; `cp -a "$B"/agetor.sqlite* ~/.agetor/`; `git switch --detach "$(cat "$B/commit")"`; `bun install && scripts/linux.sh build && scripts/linux.sh start`; `ln -sfn "$(cat "$B/enlace")" ~/.local/bin/agetor`. Se pierde lo hecho desde la copia. Aunque la versión vieja abra la BD migrada, hay que restaurar: `yolo` y los cambios de modelo son de la versión nueva.
