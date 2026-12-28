# Kitsune Router

**Your models. Your routes.**

Kitsune Router es una pasarela de IA local que [ByKitsune](https://bykitsune.com) mantiene y patrocina. Tú eliges los proveedores, los modelos, las cuentas y el orden en que se prueban las alternativas. No necesitas una cuenta de ByKitsune ni contratar una API alojada. La pasarela envía las solicitudes a los proveedores que configures: ejecutarla en tu equipo no implica que la inferencia se haga sin conexión.

[English](../README.md) · [Repositorio](https://github.com/ByKitsune/kitsune-router) · [Cambios](../CHANGELOG.md) · [Migración](../docs/MIGRATION.md)

## Proveedor oficial ByKitsune

En `master`, el panel destaca a ByKitsune sin darle prioridad en tus rutas. Su uso es opcional. Para conectarlo, ve a **Providers → Connect ByKitsune**, añade una clave del [panel de ByKitsune](https://bykitsune.com/dashboard?tab=keys) y selecciona **Fetch Models**. Usa las rutas `bykitsune/<model-id>` del catálogo disponible para esa clave. La API del proveedor (`https://api.bykitsune.com/v1`, autenticación Bearer) es distinta de la API local que configurarás en tus clientes.

## Estado e instalación

**Kitsune Router 1.1.2** se publicó el 23 de diciembre de 2026 en [GitHub](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.2) y está disponible en el [registro npm](https://www.npmjs.com/package/@bykitsune/router/v/1.1.2). Los [cambios posteriores en `master`](../docs/audit/2026-12-28-upstream-reconciliation.md) no forman parte de ese paquete ni se han desplegado como una nueva versión. Para probarlos, ejecuta el código fuente JavaScript y anota el commit: el número de versión sigue siendo 1.1.2.

### Instalación

**¿Ya tienes una instalación?** Antes de instalar o arrancar, detén la pasarela, sus auxiliares y todos los procesos que escriban en la base de datos. Haz una copia privada de **todo** el directorio de datos y de los archivos de secretos externos. Conserva la ruta absoluta de `DATA_DIR` y los valores efectivos de `JWT_SECRET`, `API_KEY_SECRET` y `MACHINE_ID_SALT`. Sigue la [guía de migración](../docs/MIGRATION.md) o la de [actualización desde el código fuente](../docs/audit/2026-12-22-js-router.md#updating-a-running-source-installation). No vuelvas a generar los secretos.

Para instalar y ejecutar la pasarela necesitas **Bun >=1.4.4** (`bun --version`), con `bun:sqlite` integrado. npm es el registro, no el instalador. Node.js ya no es compatible. El lanzador puede escuchar en todas las interfaces por defecto; para limitar el acceso a tu equipo, elige una de estas opciones:

```bash
bunx @bykitsune/router@1.1.2 --host 127.0.0.1

# O instala el lanzador de forma global:
bun add -g @bykitsune/router@1.1.2
kitsune-router --host 127.0.0.1
```

Bun solo ejecuta los scripts de instalación de paquetes de confianza. Antes de conceder ese permiso, revisa `postinstall`: prepara los datos privados y el componente de la bandeja del sistema.

### Instalación nueva desde el código fuente

Esta alternativa inicia el servidor de desarrollo de `master` desde la raíz del repositorio (shell POSIX). Usa `bun.lock` sin modificarlo. La integración continua y la compilación del contenedor usan Bun 1.4.5. Para producción, sigue la [guía de instalación](../docs/INSTALLATION.md#source-checkout).

`next dev` no genera los secretos del lanzador. Sin un `JWT_SECRET` aleatorio de al menos 32 caracteres no podrás iniciar sesión. El ejemplo genera los secretos una sola vez en `kitsune-router.source.env`, fuera del repositorio. Si el archivo ya existe, revisa a qué instalación pertenece antes de continuar. Mantenlo en privado y reutilízalo en cada arranque.

```bash
git clone https://github.com/ByKitsune/kitsune-router.git
cd kitsune-router
# Mantén los secretos fuera del repositorio y de la compilación.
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
  if (error.code !== "EEXIST") throw error; // No sobrescribas una instalación existente.
}
BUN
chmod 600 "$kitsune_env"
bun install --frozen-lockfile
bun run check:deps
bun --env-file="$kitsune_env" run dev --hostname 127.0.0.1
```

## Integración

Antes de permitir acceso remoto, configura un `INITIAL_PASSWORD` fuerte, exige claves de acceso a la API y usa HTTPS con autenticación. Abre `http://127.0.0.1:20128/dashboard` y conecta en **Providers** una cuenta que tengas permiso para usar con la pasarela. En **Endpoint → API Keys**, crea una **clave de la pasarela** para el cliente. No le entregues la clave del proveedor ni un token OAuth.

**Google puede suspender o bloquear de forma permanente una cuenta** por usar OAuth de Gemini CLI o Antigravity a través de una pasarela de terceros. Ambos perfiles están desactivados por defecto. La [aceptación explícita del riesgo](../docs/audit/2026-12-22-js-router.md#google-oauth-risk) al arrancar se aplica a todas las cuentas guardadas y nuevas del perfil elegido. No equivale a un permiso de Google. Las claves de Gemini API y la autorización de Vertex AI son independientes.

Para clientes compatibles con OpenAI, usa `http://127.0.0.1:20128/v1`. Consulta `GET /v1/models` con la clave de la pasarela como token Bearer y elige un ID de chat exacto o crea el combo `my-route` del ejemplo. Ni `/api/health` ni el catálogo confirman que la cuenta pueda ejecutar ese modelo. Las pruebas de modelos pueden generar cargos.

El comando es **`kitsune-router`** y el identificador de proveedor del cliente es **`kitsunerouter`**. Integra este bloque en `~/.codex/config.toml` sin sustituir el resto de la configuración:

```toml
model_provider = "kitsunerouter"
model = "my-route"

[model_providers.kitsunerouter]
name = "Kitsune Router"
base_url = "http://127.0.0.1:20128/v1"
wire_api = "responses"
env_key = "KITSUNE_ROUTER_API_KEY"
```

En el entorno de Codex, asigna la clave emitida a `KITSUNE_ROUTER_API_KEY`. Para Claude Code, usa esa clave en `ANTHROPIC_AUTH_TOKEN` y configura `ANTHROPIC_BASE_URL=http://127.0.0.1:20128` **sin** `/v1`: el cliente añade `/v1/messages`. [Ejemplos completos](../docs/INTEGRATIONS.md).

### Operación en `master` después de 1.1.2

- **Elegir la API por modelo:** al editar un modelo de chat personalizado de un nodo compatible con OpenAI, abre **Upstream API**. Puedes fijar **Chat Completions** o **Responses API**. **Match Chat and Responses clients** conserva el protocolo de esos dos clientes y usa el predeterminado del nodo para los demás. **Provider default** elimina la selección. Guarda antes de probar. No cambia la URL base ni la clave del nodo.
- **Configurar Pi:** en **CLI Tools → Pi**, elige modelos individuales o **Add all active models**. Revisa el destino, la clave y los límites antes de aplicar los cambios. Guarda una copia de `~/.pi/agent/models.json` (o `models.json` en el directorio absoluto `PI_CODING_AGENT_DIR`) en el equipo de la pasarela: allí se modifica el archivo, no en el navegador.
- **Conectar un cliente Ollama:** envía `POST /v1/api/chat` con la clave de la pasarela, no `POST /api/chat`. La respuesta se transmite en NDJSON por defecto. Con `stream: false` recibes un solo objeto JSON.
- **Reservar una cuenta:** en **Providers → Edit Connection → Pause routing until**, indica una hora futura en la zona horaria de tu navegador. Borra el valor para reanudar antes. La pausa afecta a nuevas solicitudes, no cancela las ya enviadas ni elimina otros límites.
- **Investigar un fallo:** guarda el `x-request-id`. Si el registro de detalles ya estaba activo, busca el ID exacto en **Console log** o **Usage → Details** para revisar los intentos y la ruta del combo. [Cómo seguir una solicitud](../docs/OPERATIONS.md#trace-a-failed-request).
- **Evitar cargos duplicados:** un flujo puede interrumpirse después de un HTTP 200. Si ya hubo salida, se incurrió en un coste o no está claro si el proveedor aceptó el trabajo, la pasarela no repite la generación con otra cuenta ni con otro miembro del combo. Respeta `x-should-retry: false` y comprueba el historial y los cargos antes de enviar una solicitud nueva. No cambies de cuenta para eludir una restricción.
- **Revisar el consumo:** en **Usage → Select API key**, filtra las [solicitudes conservadas por clave](../docs/OPERATIONS.md#per-key-usage-reports) con `keyId`, nunca con la clave secreta. En **Custom** puedes elegir de 1 a 60 días naturales, ambos extremos incluidos, hasta hoy según la zona horaria de la pasarela. Si el proveedor solo informa del total de tokens, el desglose no se conoce: no es cero. Distingue los cargos declarados por el proveedor, los créditos y las estimaciones por tarifa.

## Migración y límites

Con la pasarela anterior y sus auxiliares detenidos, el inicio puede migrar `~/.zenrouter` o `~/.9router` a `~/.kitsune-router` (directorios equivalentes en `%APPDATA%` en Windows). Verifica una instantánea coherente de SQLite y los archivos copiados. Conserva los originales y no sobrescribe datos existentes. Un `DATA_DIR` explícito tiene prioridad y no se reubica.

Incluye `db/data.sqlite`, `secrets.json`, `machine-id`, `auth/` y `mitm/` en la copia. No cambies las sales criptográficas ni las raíces de confianza por el cambio de nombre. La versión 1.1.2 y `master` usan el [esquema 8](../docs/MIGRATION.md#schema-8-client-keys-in-usage-records). El historial enmascara las claves, pero los archivos privados y las copias pueden contener credenciales sin cifrar. Los nuevos ajustes usan `KITSUNE_ROUTER_*` y las cabeceras `x-kitsune-router-*`. El puerto 20128 y `/v1/*` no cambian. Actualiza el identificador del cliente a `kitsunerouter`; no dependas de alias antiguos.

**Docker:** la imagen `ghcr.io/bykitsune/kitsune-router` para `linux/amd64` se publica por separado. Verifica la etiqueta, el digest y tu permiso de descarga; ni GitHub ni npm garantizan el acceso anónimo a GHCR. Conserva el volumen y móntalo en el `DATA_DIR` efectivo (`/app/data` por defecto o la ruta absoluta configurada). Si Linux impide verificar los procesos, tras detenerlos y hacer la copia, conserva la ruta anterior con `DATA_DIR` explícito o solicita una revisión con los permisos necesarios. No omitas la comprobación. [Docker](../DOCKER.md) · [Operación](../docs/OPERATIONS.md).

La migración no recalcula los importes registrados. Antes de aplicar tarifas actuales al historial, revisa **Usage → Update usage estimates → Preview changes**. Un precio desconocido no equivale a cero. Las [comparaciones opcionales con las tarifas de API](../docs/audit/2026-12-22-price-history.md) de Codex y Claude Code no son facturas. La compresión depende de los datos; no se garantizan ahorros fijos, cuotas ilimitadas ni disponibilidad continua. Respeta las condiciones y restricciones regionales de cada proveedor. No hay sincronización automática en la nube ni un servicio alojado por defecto.

## Versiones anteriores

[GitHub Release v1.1.1](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.1) · [@bykitsune/router@1.1.1](https://www.npmjs.com/package/@bykitsune/router/v/1.1.1) · [ghcr.io/bykitsune/kitsune-router:1.1.1](https://github.com/ByKitsune/kitsune-router/blob/v1.1.1/DOCKER.md#run-111)

### Historial de noviembre de 2026

**1.0.8** se publicó en npm, GitHub Releases y el GHCR canónico. El [registro de publicación](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/33-1.0.6-publication-and-registry-verification-2026-11-05.md) recoge las verificaciones por canal. La solicitud de autorización anónima a GHCR devolvió HTTP 401, lo que no demuestra por sí solo la visibilidad del paquete. Las pruebas locales tampoco demuestran que se haya publicado una distribución.

**1.0.7** se publicó en npm, GHCR y GitHub Releases desde `b7f77d07`. Las instalaciones sucesivas de SQLite y del componente de la bandeja con `--no-save` podían eliminar dependencias entre sí. La versión 1.0.8 corrigió la conservación de las versiones fijadas.

**1.0.2: contenedor privado, acceso anónimo sin confirmar y publicación en npm bloqueada en aquella revisión.** Fuente inmutable `65c8b97d`: 9.041 pruebas superadas, 100 omitidas, cero fallos. La ejecución de recuperación `40485038668` publicó `1.0.2` y `latest` en GHCR. Se verificaron con autenticación el digest, la procedencia y el documento SPDX; la imagen publicada superó una prueba independiente de arranque. El paquete seguía en **private**: el propietario seleccionó Public sin confirmar y las solicitudes anónimas devolvieron HTTP 401. npm devolvió E403 al publicar y HTTP 404 en la consulta pública; no se confirmó el cambio de token. Las opciones documentadas entonces eran el código fuente o el acceso privado autorizado al contenedor. No hubo GitHub Release ni despliegue en producción. [Evidencia 1.0.2](../releases/RELEASE_NOTES_v1.0.2.md) · [Docker](../DOCKER.md).

Las etiquetas son inmutables. `v1.0.1` en `74583402` superó SSH/CI, pero el control de GHCR falló antes de iniciar sesión y subir la imagen. No hubo imagen canónica ni GitHub Release. La publicación en npm falló por una causa no determinada; la consulta pública devolvió HTTP 404 el 2026-10-27. `v1.0.0` en `390a6567` no se publicó en npm ni en GHCR tras fallar la prueba de migración. [Intento 1.0.1](../releases/RELEASE_NOTES_v1.0.1.md) · [Candidata 1.0.2](../releases/RELEASE_NOTES_v1.0.2.md). El reloj de prueba y los diagnósticos de npm no cambiaron el orden ni la política de rechazo ante dudas sobre la propiedad en producción. Los recuentos anteriores no verifican 1.0.2; se conserva el historial 0.x.

## Créditos y licencia

Gracias a autores y colaboradores de ZenRouter/9Router, incluido Joy, y a [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI), [RTK](https://github.com/rtk-ai/rtk), [Caveman](https://github.com/JuliusBrussee/caveman) y [Ponytail](https://github.com/DietrichGebert/ponytail). Se conservan avisos de copyright y procedencia histórica. Licencia MIT: [LICENSE](../LICENSE).
