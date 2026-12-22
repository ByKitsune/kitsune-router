# Despliegue VPS y contenedores

**Kitsune Router 1.1.1**. Consulta la etiqueta de la versión, el paquete npm exacto y la imagen etiquetada antes de instalar. [GitHub Release v1.1.1](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.1) · [@bykitsune/router@1.1.1](https://www.npmjs.com/package/@bykitsune/router/v/1.1.1) · [`ghcr.io/bykitsune/kitsune-router:1.1.1`](https://github.com/ByKitsune/kitsune-router/blob/v1.1.1/DOCKER.md)

Remoto es un gateway **administrado por ti**, no un endpoint incluido. Localhost es la máquina que hace la solicitud. No exige cuenta ByKitsune ni orden de proveedores.

## Fuentes

Usa Bun >=1.4.4, dependencias bloqueadas y build de raíz según [instalación](/es/getting-started/installation/). Configura servicio con `DATA_DIR` privado absoluto, secretos estables y contraseña fuerte; no publiques claves en unidades o imágenes.

## Contenedores

El ejemplo de Compose usa `ghcr.io/bykitsune/kitsune-router:1.1.1` para Linux amd64.

```yaml
services:
  kitsune-router:
    image: ghcr.io/bykitsune/kitsune-router:1.1.1
    platform: linux/amd64
    ports:
      - "127.0.0.1:20128:20128"
    volumes:
      - ./data:/app/data
    environment:
      DATA_DIR: /app/data
      INITIAL_PASSWORD: ${INITIAL_PASSWORD:?Set a strong dashboard password}
```

Conserva el volumen/montaje en el `DATA_DIR` efectivo: `/app/data` por defecto o tu ruta personalizada compatible. Uno vacío no es migración. Mirror Docker Hub opcional. [Docker](https://github.com/ByKitsune/kitsune-router/blob/master/DOCKER.md).

## Confianza

HTTPS autenticado, firewall, tamaños/timeouts acotados y SSE sin buffering. El proxy confiable debe añadir el peer real a `X-Forwarded-For`, no reenviar entrada del cliente. No expongas control Headroom/MITM. `https://router.example.com/v1` es un placeholder propio. Respalda todo detenido y conserva ruta/secretos/certificados. [Migración](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md) · [Operación](https://github.com/ByKitsune/kitsune-router/blob/master/docs/OPERATIONS.md). No certifica despliegue/escaneo.

## Relés para proveedores

En el panel, abre **Proxy pools → Deploy Relay** y elige una plataforma. Deja **Additional HTTPS origins** vacío para usar el catálogo integrado. Añade hasta 32 orígenes HTTPS exactos para endpoints personalizados o regionales, o elige **Custom origins only** para limitar el relé a tu lista. Para usar destinos automáticos con un relé antiguo, despliega uno nuevo, pruébalo y asígnalo a la conexión del proveedor. [Configuración del relé](https://github.com/ByKitsune/kitsune-router/blob/v1.1.1/docs/OPERATIONS.md#network-workspace-and-managed-relays)
