# Instalación

El [lanzador 1.1.2 publicado](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.2) incluye el servidor. Tanto el lanzador como el código fuente requieren **Bun 1.4.4 o posterior**. Comprueba la versión con `bun --version`. El [paquete se distribuye en el registro npm](https://www.npmjs.com/package/@bykitsune/router/v/1.1.2), pero se instala y ejecuta con Bun, no con npm ni Node.js.

## Si ya tienes una instalación

Antes de instalar o iniciar otra versión, detén el servidor, la bandeja del sistema, los procesos auxiliares y cualquier otro escritor. Guarda y verifica una copia privada de **todo** `DATA_DIR`, incluidos `db/`, `secrets.json`, `machine-id`, `auth/` y `mitm/`. Conserva también la configuración externa y los valores efectivos de `JWT_SECRET`, `API_KEY_SECRET` y `MACHINE_ID_SALT`. No generes otros para actualizar.

Mantén el mismo `DATA_DIR` absoluto y el mismo volumen. El valor explícito evita el traslado de directorio, pero no la actualización del esquema. Si vienes de ZenRouter o 9Router, consulta primero la [migración](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md). Para actualizar desde el código fuente, sigue el [procedimiento para instalaciones existentes](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/2026-12-22-js-router.md#updating-a-running-source-installation).

## Lanzador 1.1.2

En una instalación nueva, configura una contraseña segura en `INITIAL_PASSWORD` en el entorno privado del proceso. El lanzador puede escuchar en todas las interfaces si omites `--host`. Para limitar el acceso a este equipo, elige **una** de estas opciones.

Sin instalación global:

```bash
bunx @bykitsune/router@1.1.2 --host 127.0.0.1
```

Con instalación global:

```bash
bun add -g @bykitsune/router@1.1.2
kitsune-router --check-install
kitsune-router --host 127.0.0.1
```

Bun solo ejecuta los scripts de instalación de paquetes de confianza. Revisa el [script `postinstall`](https://github.com/ByKitsune/kitsune-router/blob/v1.1.2/cli/hooks/postinstall.js) antes de autorizarlo: prepara el estado privado y la bandeja del sistema. `--check-install` comprueba los archivos del servidor sin iniciarlo ni probar un proveedor.

Usa `bun pm -g ls` para consultar la instalación global y `bun remove -g @bykitsune/router` para quitar el paquete sin borrar los datos. Las opciones del comando se consultan con `kitsune-router --help`.

## Código fuente

La rama `master` ejecuta el gateway de JavaScript con Bun. Incluye [cambios posteriores a 1.1.2](/es/changelog/); anota el commit si necesitas reproducir una instalación. No requiere el proceso de la rama `rust`. Los comandos se ejecutan en la raíz, donde `bun install --frozen-lockfile` lee `bun.lock`. La integración continua y la compilación del contenedor usan Bun 1.4.5.

Si administras tú las actualizaciones, puedes definir `KITSUNE_ROUTER_DISABLE_UPDATE_CHECK=1` al iniciar la versión de `master`. El lanzador y el panel omiten las consultas opcionales al registro y los avisos, pero siguen mostrando la versión local. `--skip-update` solo afecta al lanzador. La ausencia de un aviso no confirma que estés al día.

**Solo para una instalación nueva** en un intérprete de órdenes POSIX: crea una vez `kitsune-router.source.env` fuera del repositorio. El servidor de desarrollo y el ejecutable independiente no generan los secretos del lanzador. Sin un `JWT_SECRET` aleatorio de al menos 32 caracteres falla el inicio de sesión. Si ya existe el archivo, comprueba en privado su contenido y la ruta de datos antes de continuar.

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
  if (error.code !== "EEXIST") throw error; // No sobrescribas una instalación anterior.
}
BUN
chmod 600 "$kitsune_env"
bun install --frozen-lockfile
bun run check:deps
bun --env-file="$kitsune_env" run dev --hostname 127.0.0.1
```

Para producción, detén el servidor de desarrollo y conserva el mismo archivo privado. No dejes archivos `.env` con secretos dentro del repositorio: pueden acabar en la compilación. Durante la compilación usa un directorio de datos aislado, nunca la base de producción. En la misma terminal:

```bash
build_state="$(mktemp -d)" && DATA_DIR="$build_state" bun run build
```

Cuando termine correctamente, inicia el servidor:

```bash
HOSTNAME=127.0.0.1 bun --env-file="$kitsune_env" .next/standalone/custom-server.js
```

El servidor independiente cambia de directorio y lee `HOSTNAME` y `PORT` del entorno. Un `DATA_DIR` relativo puede abrir una base vacía. No ejecutes el archivo de entorno como un script: Bun expande referencias como `$NOMBRE`; si tus valores existentes contienen dólares literales, expórtalos antes de iniciar el servicio. [Instrucciones de compilación](https://github.com/ByKitsune/kitsune-router/blob/master/docs/INSTALLATION.md#source-checkout)

## Datos y primer inicio

El lanzador usa por defecto `~/.kitsune-router` en macOS y Linux o `%APPDATA%\kitsune-router` en Windows. El ejemplo de código fuente elige expresamente `.data` con una ruta absoluta. La configuración y el uso se guardan en `db/data.sqlite` mediante `bun:sqlite`; `db.json` y `usage.json` son fuentes de importación antiguas.

La revisión de `master` del 28 de diciembre conserva el esquema 8 y la revisión 5 del registro de migraciones. Si el esquema es anterior al 8, el primer arranque con 1.1.2 necesita espacio para una copia verificada de SQLite y para actualizar el historial. No borres archivos WAL ni modifiques la versión del esquema para forzar el arranque. Verifica el acceso al panel, las conexiones, los combos y el uso por clave antes de retirar la copia anterior.

[Inicio rápido](/es/getting-started/quick-start/) · [Contenedores](/es/deployment/cloud/) · [Recuperación](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md#rollback)
