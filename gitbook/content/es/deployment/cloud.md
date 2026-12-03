# Despliegue VPS y contenedores

**Kitsune Router 1.1.0**. Consulta la etiqueta de la versión, el paquete npm exacto y la imagen etiquetada antes de instalar. [GitHub Release v1.1.0](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.0) · [@bykitsune/router@1.1.0](https://www.npmjs.com/package/@bykitsune/router/v/1.1.0) · [ghcr.io/bykitsune/kitsune-router:1.1.0](https://github.com/orgs/ByKitsune/packages/container/package/kitsune-router)

Remoto es un gateway **administrado por ti**, no un endpoint incluido. Localhost es la máquina que hace la solicitud. No exige cuenta ByKitsune ni orden de proveedores.

## Fuentes

Usa Bun >=1.4.4, dependencias bloqueadas y build de raíz según [instalación](/es/getting-started/installation/). Configura servicio con `DATA_DIR` privado absoluto, secretos estables y contraseña fuerte; no publiques claves en unidades o imágenes.

## Contenedores

El ejemplo de Compose usa `ghcr.io/bykitsune/kitsune-router:1.1.0` para Linux amd64.

**Registro histórico de 1.0.2; no determina el estado de 1.0.6:** **GHCR 1.0.2 publicado, pero privado.** Recovery `40485038668` usó tooling `802c61bf` y runtime inmutable `65c8b97d`; lectura autenticada digest/proveniencia/SPDX y smoke de la imagen publicada pasaron. `1.0.2`/`latest` comparten índice `sha256:7abd76eee998d516020cbe015e6989394085dbfc7c330559e945a2c21494d45b`. El ejemplo de 1.0.2 requería acceso privado autorizado o confirmación de Public y lectura anónima. Public seleccionado no confirmado, grants anónimos HTTP 401. Solo **linux/amd64**. [Digest y evidencia](https://github.com/ByKitsune/kitsune-router/blob/master/DOCKER.md).

```yaml
services:
  kitsune-router:
    image: ghcr.io/bykitsune/kitsune-router:1.1.0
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
