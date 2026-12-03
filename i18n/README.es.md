# Kitsune Router

**Your models. Your routes.**

Gateway de IA local-first y neutral entre proveedores, mantenido y patrocinado por [ByKitsune](https://bykitsune.com). Tú eliges modelos, cuentas y orden de fallback. No requiere cuenta de ByKitsune ni comprar una API alojada. Las solicitudes siguen llegando a los proveedores configurados: local-first no significa inferencia sin conexión.

[English](../README.md) · [Repositorio](https://github.com/ByKitsune/kitsune-router) · [Cambios](../CHANGELOG.md) · [Migración](../docs/MIGRATION.md)

## Proveedor oficial ByKitsune

ByKitsune aparece destacado como proveedor oficial principal. En **Providers**, selecciona **Connect ByKitsune**, añade una clave del [panel de claves de ByKitsune](https://bykitsune.com/dashboard?tab=keys) y selecciona **Fetch Models**. La base de la API es `https://api.bykitsune.com/v1`, con autenticación Bearer; usa las rutas `bykitsune/<model-id>` del catálogo obtenido. Tú sigues eligiendo las cuentas y el orden de las rutas.

Esta integración corresponde al código fuente actual.

## Estado e instalación

**Kitsune Router 1.1.0**. Consulta la etiqueta de la versión, el paquete npm exacto y la imagen etiquetada antes de instalar. [GitHub Release v1.1.0](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.0) · [@bykitsune/router@1.1.0](https://www.npmjs.com/package/@bykitsune/router/v/1.1.0) · [ghcr.io/bykitsune/kitsune-router:1.1.0](https://github.com/orgs/ByKitsune/packages/container/package/kitsune-router)

### Historial de noviembre de 2026

**1.0.8 publicado en npm, GitHub Release y el GHCR canónico.** El [registro de publicación](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/33-1.0.6-publication-and-registry-verification-2026-11-05.md) reúne las lecturas de verificación y los límites de cada canal. El acceso anónimo a GHCR se comprueba por separado: el grant anónimo observado devolvió HTTP 401, lo que por sí solo no determina la visibilidad del paquete.

La verificación del código y la disponibilidad de una distribución son resultados distintos. Comprueba cada canal en el registro anterior antes de instalar.

**Antecedente de 1.0.7:** npm, GHCR y GitHub Release se publicaron desde `b7f77d07`; su instalador podía eliminar dependencias entre las operaciones secuenciales `--no-save` de SQLite y bandeja. El código 1.0.8 corrige la retención de esos pins. El [registro de publicación](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/33-1.0.6-publication-and-registry-verification-2026-11-05.md) conserva el problema observado y el estado de cada distribución.

**Historial de distribución de 1.0.2 (lecturas de aquella revisión):**

**Contenedor 1.0.2 publicado en privado; acceso anónimo pendiente; npm bloqueado.** Fuente inmutable `65c8b97d`: 9.041 aprobados, 100 omitidos, cero fallos. Recovery `40485038668` publicó GHCR `1.0.2`/`latest`; lectura autenticada digest/proveniencia/SPDX y smoke independiente de la imagen publicada pasaron. El paquete sigue **private**: el propietario seleccionó Public, sin confirmar, y grants anónimos HTTP 401. npm sigue E403 con lectura pública HTTP 404; reemplazo de token por el usuario no confirmado. Comandos npm solo tras publicación npm verificada; usa fuentes o acceso privado autorizado al contenedor. Sin GitHub Release ni despliegue de producción. [Evidencia 1.0.2](../releases/RELEASE_NOTES_v1.0.2.md) · [Docker](../DOCKER.md).

Los tags no se mueven: `v1.0.1` en `74583402` pasó SSH/CI, pero el control GHCR falló antes de login/push, sin imagen canónica. npm publish falló por causa aún desconocida; lectura pública HTTP 404 el 2026-10-27 y sin GitHub Release. `v1.0.0` en `390a6567` no publicó npm/GHCR tras fallar la prueba de migración. [Intento 1.0.1](../releases/RELEASE_NOTES_v1.0.1.md) · [Candidata 1.0.2](../releases/RELEASE_NOTES_v1.0.2.md). El reloj de prueba y los diagnósticos npm no cambian el orden ni la política fail-closed de producción. Los recuentos antiguos no verifican 1.0.2; historia 0.x intacta.

### Instalación

Requiere **Node.js >=22.19.0**. Solo después de publicar:

```bash
npm install -g @bykitsune/router@1.1.0
kitsune-router
# Alternativa: npx @bykitsune/router@1.1.0
```

Desde el repositorio canónico confirmado o tu copia existente, en la raíz sin subdirectorio `app/`:

Solo para una instalación **nueva**: genera una vez el secreto en `kitsune-router.source.env` privado (shell POSIX/Bun). `next dev` no ejecuta el generador del launcher; sin `JWT_SECRET` aleatorio de al menos 32 caracteres falla el login. En migraciones conserva los secretos efectivos `JWT_SECRET`, `API_KEY_SECRET`, `MACHINE_ID_SALT` y `DATA_DIR` absoluto. Revisa el archivo y sustituye valores de ejemplo únicamente en instalaciones nuevas; no lo publiques ni lo incluyas en Git.

Usa Bun para desarrollo y producción desde código fuente. [Instalación con Bun](../docs/INSTALLATION.md#source-checkout)

```bash
git clone https://github.com/ByKitsune/kitsune-router.git
cd kitsune-router
# Keep runtime secrets outside the checkout and standalone build.
kitsune_env="$(dirname "$PWD")/kitsune-router.source.env"
bun - "$kitsune_env" "$PWD/.data" <<'BUN'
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
BUN
chmod 600 "$kitsune_env"
bun install --frozen-lockfile
bun run check:deps
bun --env-file="$kitsune_env" run dev --hostname 127.0.0.1
```

Configura un `INITIAL_PASSWORD` fuerte antes de exponer el servicio. Abre `http://localhost:20128/dashboard`, conecta un proveedor permitido y crea/copia una clave del gateway. Base del cliente: `http://localhost:20128/v1`. Consulta los modelos de tu instalación; `/api/health` no verifica acceso al proveedor.

## Integración

El comando es **`kitsune-router`**; el identificador de proveedor es **`kitsunerouter`**. Codex usa `~/.codex/config.toml`:

```toml
model_provider = "kitsunerouter"
model = "my-route"

[model_providers.kitsunerouter]
name = "Kitsune Router"
base_url = "http://localhost:20128/v1"
wire_api = "responses"
env_key = "KITSUNE_ROUTER_API_KEY"
```

Crea primero el combo de ejemplo `my-route`. La variable contiene una clave emitida, no crea una. Para Claude Code, usa `ANTHROPIC_BASE_URL=http://localhost:20128`: el cliente añade `/v1/messages`. Revisa los presets y conserva el resto de la configuración. [Ejemplos completos](../docs/INTEGRATIONS.md).

## Migración y límites

Detén el gateway anterior y sus auxiliares, y respalda **todo** el directorio privado. El inicio puede migrar `~/.zenrouter` o `~/.9router` a `~/.kitsune-router` (equivalentes en `%APPDATA%` en Windows), verificando una instantánea SQLite coherente y los archivos copiados. Conserva los originales y no sobrescribe destinos existentes. Un `DATA_DIR` explícito tiene prioridad y no se reubica.

Conserva `db/data.sqlite`, `secrets.json`, `machine-id`, `auth/` y `mitm/`; no cambies sales criptográficas ni raíces de certificados confiables solo por el nombre. No presupongas que todas las credenciales están cifradas en reposo. Los nuevos ajustes usan `KITSUNE_ROUTER_*`, las cabeceras `x-kitsune-router-*` y el proveedor `kitsunerouter`. `/v1/*` y el puerto 20128 no cambian; no se exige un alias del comando/proveedor anterior.

Docker conserva el volumen/montaje en el `DATA_DIR` efectivo: `/app/data` por defecto o ruta absoluta personalizada compatible; solo linux/amd64. En Linux restringido, detén/respalda y conserva la ruta con `DATA_DIR` explícito sin reubicar, o pide revisión privilegiada; no ignores permisos. Verifica la imagen; espejo Docker Hub opcional. [Instalación](../docs/INSTALLATION.md) · [Docker](../DOCKER.md) · [Operación](../docs/OPERATIONS.md).

La compresión depende de la carga; no hay ahorro fijo, cuotas ilimitadas ni disponibilidad garantizada. Las estimaciones no son facturas y un precio desconocido no es cero. Respeta permisos, regiones y condiciones del proveedor. No hay servicio Kitsune alojado por defecto; la sincronización antigua se eliminó. Las pruebas de fuente/artefactos locales no demuestran publicación. [Evidencia 1.0.2](../releases/RELEASE_NOTES_v1.0.2.md).

## Créditos y licencia

Gracias a autores y colaboradores de ZenRouter/9Router, incluido Joy, y a [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI), [RTK](https://github.com/rtk-ai/rtk), [Caveman](https://github.com/JuliusBrussee/caveman) y [Ponytail](https://github.com/DietrichGebert/ponytail). Se conservan avisos de copyright y procedencia histórica. Licencia MIT: [LICENSE](../LICENSE).
