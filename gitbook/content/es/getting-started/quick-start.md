# Inicio rápido

**Kitsune Router 1.1.0**. Consulta la etiqueta de la versión, el paquete npm exacto y la imagen etiquetada antes de instalar. [GitHub Release v1.1.0](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.0) · [@bykitsune/router@1.1.0](https://www.npmjs.com/package/@bykitsune/router/v/1.1.0) · [ghcr.io/bykitsune/kitsune-router:1.1.0](https://github.com/orgs/ByKitsune/packages/container/package/kitsune-router)

**Your models. Your routes.** El launcher de npm requiere Node.js 22.19.0 o posterior. Para ejecutar desde el código fuente, usa Bun.

**Registro histórico de 1.0.2; no determina el estado de 1.0.6:** **Contenedor 1.0.2 publicado en privado, pull anónimo pendiente, npm bloqueado.** Runtime sigue `65c8b97d`. Usa [fuentes](/es/getting-started/installation/) o [acceso privado autorizado al contenedor](/es/deployment/cloud/). Las instrucciones de 1.0.2 condicionaban el launcher a publicación/readback de **npm**, con Node.js >=22.19.0; la publicación del contenedor no publicaba el launcher npm.

```bash
npx @bykitsune/router@1.1.0
```

## Configura el gateway

1. Define un `INITIAL_PASSWORD` fuerte en tu entorno privado y abre `http://localhost:20128/dashboard`.
2. Conecta un upstream autorizado mediante OAuth/API key; el gateway no concede suscripciones ni cuota ilimitada.
3. Crea/copia una clave del gateway y guárdala como `KITSUNE_ROUTER_API_KEY` en el entorno cliente. La variable no crea una clave.
4. Selecciona un modelo realmente habilitado o crea un combo de ejemplo `my-route`.

```bash
curl http://localhost:20128/api/health
curl http://localhost:20128/v1/models \
  -H "Authorization: Bearer $KITSUNE_ROUTER_API_KEY"
```

Health no verifica inferencia ni permisos upstream. Base OpenAI-compatible: `http://localhost:20128/v1`. Clave de proveedor **`kitsunerouter`**; comando **`kitsune-router`**. Consulta [Codex](/es/integration/codex/) y [Claude Code](/es/integration/claude-code/) para sus diferencias.

Antes de actualizar, detén gateway y auxiliares, respalda todo el directorio privado y lee [migración](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md). No cambies el volumen, las sales ni certificados confiables por un cambio de nombre.
