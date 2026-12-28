# Bienvenido a Kitsune Router

**Your models. Your routes.** Kitsune Router conecta tus herramientas de IA con los modelos que elijas a través de una API local. Tú decides qué cuentas usar y en qué orden probar las alternativas. [ByKitsune](https://bykitsune.com) mantiene y patrocina el proyecto; no necesitas una cuenta de ByKitsune ni comprar sus servicios.

Para empezar con la **versión publicada 1.1.2**, usa [Bun 1.4.4 o posterior](/es/getting-started/installation/). El panel está en `http://127.0.0.1:20128/dashboard` y la base para clientes compatibles con OpenAI es `http://127.0.0.1:20128/v1`.

- [Inicio rápido](/es/getting-started/quick-start/): conecta un proveedor, obtén una clave del gateway y consulta los modelos.
- [Codex CLI](/es/integration/codex/), [Claude Code](/es/integration/claude-code/) y [otros clientes](/es/integration/other-tools/): elige la URL y el protocolo adecuados.
- [Combos](/es/features/combos/) y [enrutamiento](/es/features/smart-routing/): configura alternativas para un modelo o reparte solicitudes entre cuentas.

## Proveedor oficial ByKitsune

En el código fuente actual, **Providers → Connect ByKitsune** permite añadir una clave del [panel de ByKitsune](https://bykitsune.com/dashboard?tab=keys). Pulsa **Fetch Models** para ver las rutas `bykitsune/<model-id>` disponibles con esa clave. La integración usa `https://api.bykitsune.com/v1` con autenticación Bearer. Que el panel destaque al proveedor oficial no le da prioridad en tus rutas.

## Estado de publicación

[GitHub Release v1.1.2](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.2) · [Paquete 1.1.2 del registro npm](https://www.npmjs.com/package/@bykitsune/router/v/1.1.2) · [Registro de cambios](/es/changelog/)

La rama `master` de JavaScript y Bun incluye cambios posteriores a la etiqueta aunque aún indica `1.1.2`. Identifica esas compilaciones por su commit. Los cambios de la rama no actualizan una instalación ni suponen otra publicación o despliegue. La imagen de contenedor se publica por separado: [comprueba su etiqueta y su digest](/es/deployment/cloud/).

Si usas `master`, en **CLI Tools** puedes [configurar Pi, Hermes Agent y jcode](/es/integration/other-tools/) en el equipo del gateway. Para comparar el consumo de dos clientes, asigna una clave distinta a cada uno y elige el período en [Usage → Select API key](/es/features/quota-tracking/).

| Superficie | Destino |
| --- | --- |
| Repositorio | [ByKitsune/kitsune-router](https://github.com/ByKitsune/kitsune-router) |
| npm | `@bykitsune/router` |
| Comando | `kitsune-router` |
| Identificador de proveedor en el cliente | `kitsunerouter` |
| Imagen canónica | `ghcr.io/bykitsune/kitsune-router` |

## Capacidades y límites

La configuración y el uso se guardan en SQLite en tu equipo. Las solicitudes sí llegan al proveedor elegido y, si activas un servicio de compresión, este puede recibir el contenido. No hay sincronización automática con la nube. Para el [acceso remoto](/es/deployment/cloud/) necesitas tu propio servicio HTTPS con autenticación.

Las herramientas y los formatos admitidos dependen de cada ruta. La compresión no garantiza un ahorro fijo ni el enrutamiento garantiza cuota o disponibilidad. En [Cuota y uso](/es/features/quota-tracking/) puedes distinguir estimaciones, cargos y costes desconocidos.

¿Ya usabas ZenRouter o 9Router? Lee la [guía de migración](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md) antes de iniciar el servicio. Se conservan la [licencia MIT, los avisos y los créditos](https://github.com/ByKitsune/kitsune-router/blob/master/LICENSE).
