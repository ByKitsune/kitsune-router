# Bienvenido a Kitsune Router

**Kitsune Router 1.1.1**. Consulta la etiqueta de la versión, el paquete npm exacto y la imagen etiquetada antes de instalar. [GitHub Release v1.1.1](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.1) · [@bykitsune/router@1.1.1](https://www.npmjs.com/package/@bykitsune/router/v/1.1.1) · [`ghcr.io/bykitsune/kitsune-router:1.1.1`](https://github.com/ByKitsune/kitsune-router/blob/v1.1.1/DOCKER.md)

**Your models. Your routes.** Gateway de IA local-first y neutral entre proveedores, mantenido y patrocinado por [ByKitsune](https://bykitsune.com). Elige tus modelos, cuentas y orden de fallback, sin cuenta ByKitsune ni compra obligatoria. Las solicitudes siguen llegando a los upstreams configurados; no es inferencia offline.

## Proveedor oficial ByKitsune

ByKitsune aparece destacado como proveedor oficial principal. En **Providers**, selecciona **Connect ByKitsune**, añade una clave del [panel de claves de ByKitsune](https://bykitsune.com/dashboard?tab=keys) y selecciona **Fetch Models**. La base de la API es `https://api.bykitsune.com/v1`, con autenticación Bearer; usa las rutas `bykitsune/<model-id>` del catálogo obtenido. Tú sigues eligiendo las cuentas y el orden de las rutas.

Esta integración corresponde al código fuente actual.

## Estado de publicación

[Cambios en 1.1.1](/es/changelog/)

| Superficie | Destino |
| --- | --- |
| Repositorio | [ByKitsune/kitsune-router](https://github.com/ByKitsune/kitsune-router) |
| npm | `@bykitsune/router` |
| Comando | `kitsune-router` |
| Clave de proveedor | `kitsunerouter` |
| Imagen canónica | `ghcr.io/bykitsune/kitsune-router` |

## Capacidades y límites

Traducción de protocolos con límites por ruta, combos y cuentas configurables, uso local en SQLite y compresión opcional. No garantiza cuotas ilimitadas, ahorro fijo ni disponibilidad continua. Estimaciones no son facturas; desconocido no es gratis. Se eliminó la sincronización antigua; el acceso remoto requiere tu propio servicio con autenticación y HTTPS.

[Inicio rápido](/es/getting-started/quick-start/) · [Instalación](/es/getting-started/installation/) · [Integraciones](/es/integration/other-tools/) · [Migración](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md). Se mantienen licencia MIT, avisos y créditos ZenRouter/9Router: [LICENSE](https://github.com/ByKitsune/kitsune-router/blob/master/LICENSE).
