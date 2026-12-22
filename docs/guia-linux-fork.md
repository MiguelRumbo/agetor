# Guía: compilar e instalar este fork en Linux

Para después de cualquier cambio. El detalle de cómo funciona el port está en [linux-port.md](linux-port.md).

> **No instales la app publicada por `alamops/agetor`:** reemplaza los cambios del fork. Compila siempre desde este repositorio.

Hay dos formas de usarlo. Comparten `~/.agetor`, así que **usa una a la vez**:

| Forma | Qué es | Se actualiza con |
|---|---|---|
| App de escritorio | ventana nativa, en el menú de aplicaciones | [Instalar la app](#2-app-de-escritorio) |
| Navegador | core + UI en `http://localhost:5173`, y el comando `agetor` | [Compilar el comando y la web](#1-comando-agetor-y-ui-en-navegador) |

## Antes de actualizar

```bash
agetor ls                       # no debe haber tareas en ejecución
scripts/linux.sh stop           # y cierra la app de escritorio desde su menú
git switch main && git pull --ff-only
```

Si el cambio trae migraciones de base de datos (archivos nuevos en `src/bun/migrations/`), copia antes los datos:

```bash
B=~/agetor-copia-$(date +%F-%H%M); mkdir "$B" && cp -a ~/.agetor/agetor.sqlite* "$B"/ && git rev-parse ORIG_HEAD > "$B/commit"
```

## Instalar

Si vas a actualizar las dos, haz primero la app (2) y después el comando (1): **`bun run build:linux` borra `artifacts-linux/`**, donde vive el comando.

### 2. App de escritorio

Requisitos (Ubuntu/Debian): `libwebkit2gtk-4.1-0`, `libayatana-appindicator3-1`, `libnotify-bin`.

```bash
bun install
bun run build:linux
rm -rf /tmp/agetor-instalar && mkdir /tmp/agetor-instalar
tar -xzf artifacts-linux/Agetor-linux-x64.tar.gz -C /tmp/agetor-instalar   # arm64: Agetor-linux-arm64.tar.gz
/tmp/agetor-instalar/installer
rm -rf /tmp/agetor-instalar
```

Queda en `~/.local/share/sh.alamops.agetor/stable/app` y aparece como **Agetor** en el menú. El instalador no la abre. No se actualiza sola: el fork no publica releases.

### 1. Comando `agetor` y UI en navegador

```bash
scripts/linux.sh build
ln -sfn "$PWD/artifacts-linux/agetor-linux-x64" ~/.local/bin/agetor        # solo la primera vez
scripts/linux.sh start          # imprime la URL; scripts/linux.sh open la abre
scripts/linux.sh stop
```

## Comprobar un cambio antes de instalarlo

```bash
bun run typecheck && bun run lint:async
bun test <archivos tocados>
bun scripts/test-ci.ts --workers 8      # suite completa, ~35 min
```

En la suite ya fallan unas 217 pruebas en este equipo, las mismas que en el upstream (medido el 2026-12-21). Lo que importa es que no aparezcan archivos nuevos.

Para probar sin tocar tus datos: `AGETOR_DATA_DIR=$(mktemp -d) AGETOR_API_PORT=4399 scripts/linux.sh start`, y `stop` con las mismas variables.

El cambio va en una rama `<tipo>/<tema>` y entra por PR a `main` (ver [CLAUDE.md](../CLAUDE.md)).

## Volver atrás

```bash
scripts/linux.sh stop
rm -f ~/.agetor/agetor.sqlite{,-wal,-shm} && cp -a ~/agetor-copia-<fecha>/agetor.sqlite* ~/.agetor/
git switch --detach "$(cat ~/agetor-copia-<fecha>/commit)"
scripts/linux.sh build && scripts/linux.sh start
```

Se pierde lo hecho desde la copia.

## Desinstalar la app

```bash
rm -rf ~/.local/share/sh.alamops.agetor ~/.local/share/applications/Agetor.desktop
```

No borra tus datos (`~/.agetor`).
