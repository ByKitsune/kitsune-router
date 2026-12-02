# Instalación

**1.0.8 publicado en npm, GitHub Release y el GHCR canónico.** El [registro de publicación](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/33-1.0.6-publication-and-registry-verification-2026-11-05.md) reúne las lecturas de verificación y los límites de cada canal. El acceso anónimo a GHCR se comprueba por separado: el grant anónimo observado devolvió HTTP 401, lo que por sí solo no determina la visibilidad del paquete.

**Antecedente de 1.0.7:** npm, GHCR y GitHub Release se publicaron desde `b7f77d07`; su instalador podía eliminar dependencias entre las operaciones secuenciales `--no-save` de SQLite y bandeja. El código 1.0.8 corrige la retención de esos pins. El [registro de publicación](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/33-1.0.6-publication-and-registry-verification-2026-11-05.md) conserva el problema observado y el estado de cada distribución.

**Objetivo actual: 1.0.8.** Los comandos del launcher requieren **Node.js >=22.19.0** y la publicación/lectura confirmada de npm 1.0.8. Consulta el [registro de publicación](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/33-1.0.6-publication-and-registry-verification-2026-11-05.md) antes de instalarlos; GitHub Release, npm y GHCR tienen resultados independientes. La instalación desde fuentes sigue disponible.

**Registro histórico de 1.0.2; no determina el estado de 1.0.6:** **Fuente 1.0.2 verificada; contenedor publicado en privado; npm bloqueado.** Runtime sigue `65c8b97d`. Recovery `40485038668` publicó GHCR y pasó lectura autenticada digest/proveniencia/SPDX y smoke de la imagen publicada. Paquete aún **private**: Public seleccionado sin confirmar, grants anónimos HTTP 401. Usa fuentes o [acceso privado autorizado](/es/deployment/cloud/). npm `@bykitsune/router` sigue E403/readback público HTTP 404, cambio de token no confirmado. Los comandos de 1.0.2 se condicionaban a publicación/readback npm, con **Node.js >=22.19.0**. [Evidencia](/es/changelog/).

## Launcher después de publicar

```bash
npx @bykitsune/router@1.0.8
# O:
npm install -g @bykitsune/router@1.0.8
kitsune-router
```

Consulta con `npm ls -g @bykitsune/router`; elimina con `npm uninstall -g @bykitsune/router` sin borrar datos. Evita ejecutar scripts npm con sudo para corregir permisos.

El launcher puede escuchar en todas las interfaces por defecto. Añade `--host 127.0.0.1` para uso solo local; consulta `kitsune-router --help`. Local-first no garantiza aislamiento de red.

## Código fuente

En la raíz del repositorio confirmado o tu checkout existente, sin subcarpeta `app/`.

Solo en instalación **nueva**, genera una vez el secreto en `kitsune-router.source.env` privado (POSIX shell/Node.js). `next dev` no usa el generador del launcher: login falla sin `JWT_SECRET` aleatorio de al menos 32 caracteres. Para actualizar conserva secretos JWT/API/identidad y `DATA_DIR` efectivo según [migración](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md). Revisa otros valores de ejemplo solo para instalación nueva; nunca publiques/commitees `kitsune-router.source.env`.

Usa Bun para desarrollo y producción desde código fuente. El ejemplo de abajo usa la ruta compatible con Node.js. [Instalación con Bun](https://github.com/ByKitsune/kitsune-router/blob/master/docs/INSTALLATION.md#source-checkout)

```bash
git clone https://github.com/ByKitsune/kitsune-router.git
cd kitsune-router
# Keep runtime secrets outside the checkout and standalone build.
kitsune_env="$(dirname "$PWD")/kitsune-router.source.env"
node --input-type=module - "$kitsune_env" "$PWD/.data" <<'NODE'
import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
const values = {
  JWT_SECRET: randomBytes(32).toString("hex"),
  API_KEY_SECRET: randomBytes(32).toString("hex"),
  MACHINE_ID_SALT: randomBytes(32).toString("hex"),
  INITIAL_PASSWORD: randomBytes(24).toString("hex"),
  DATA_DIR: process.argv[3],
};
try {
  writeFileSync(process.argv[2], Object.entries(values).map(([key, value]) =>
    `${key}=${JSON.stringify(value)}`).join("\n") + "\n", { flag: "wx", mode: 0o600 });
} catch (error) {
  if (error.code !== "EEXIST") throw error; // Preserve an existing installation.
}
NODE
chmod 600 "$kitsune_env"
npm ci
node scripts/check-installed-dependencies.mjs
# Parse env as data; keep --env-file out of Next worker NODE_OPTIONS.
node --env-file="$kitsune_env" -e '
const result = require("node:child_process").spawnSync(process.execPath,
  ["node_modules/next/dist/bin/next", "dev", "--port", "20128", "--hostname", "127.0.0.1"],
  { env: process.env, stdio: "inherit" });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
'
```

Producción: `npm run build:node` y después `HOSTNAME=127.0.0.1 node --env-file="$kitsune_env" .next/standalone/custom-server.js`. Usa `DATA_DIR` absoluto y un `INITIAL_PASSWORD` fuerte antes de exponer el servicio.

Estado por defecto: `~/.kitsune-router` o `%APPDATA%\kitsune-router` en Windows. La base activa es `db/data.sqlite`, no `db.json`; conserva secretos, identidad, auth y certificados. Detén y respalda todo el estado antiguo; `DATA_DIR` explícito no se reubica. [Migración](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md) · [Docker](https://github.com/ByKitsune/kitsune-router/blob/master/DOCKER.md) · [Inicio rápido](/es/getting-started/quick-start/). No se certifica un test/build actual.
