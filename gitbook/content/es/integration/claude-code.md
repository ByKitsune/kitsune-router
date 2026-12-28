# Integración con Claude Code

Claude Code se conecta mediante la API Messages. [Inicia Kitsune Router](/es/getting-started/quick-start/), conecta un proveedor autorizado y guarda una clave activa del gateway en `KITSUNE_ROUTER_API_KEY`. No uses el token de renovación del proveedor. Sustituye `my-route` por una ruta compatible o [crea ese combo](/es/features/combos/).

## Entorno cliente

Claude Code añade `/v1/messages`: usa el origen **sin `/v1`**. Prueba primero en una terminal con un perfil que no envíe claves ni cabeceras de otro servicio.

```bash
export ANTHROPIC_BASE_URL="http://127.0.0.1:20128"
export ANTHROPIC_AUTH_TOKEN="$KITSUNE_ROUTER_API_KEY"
claude --model my-route
```

Si administras un proxy en `https://router.example.com/equipo/v1`, usa `https://router.example.com/equipo` como base. Conserva el prefijo del proxy; quita solo la versión y el método finales.

## Perfil y credenciales

La configuración de **CLI Tools → Claude Code** modifica el objeto `env` de `~/.claude/settings.json`. Copia el archivo antes de aplicar cambios. Para usar otro perfil, inicia Claude Code y el gateway local con el mismo `CLAUDE_CONFIG_DIR` absoluto. Claude Desktop usa una configuración distinta.

En el código fuente posterior a 1.1.2, el panel puede reutilizar el token guardado para el mismo destino. Si al cambiar de servidor detecta otra `ANTHROPIC_API_KEY` o `ANTHROPIC_CUSTOM_HEADERS`, usa un perfil separado. No envíes las credenciales anteriores al nuevo destino.

## Recuento y permisos de herramientas

En `master`, `POST /v1/messages/count_tokens` devuelve una **estimación local de texto**, identificada por `x-kitsune-router-token-count: local-text-estimate`. Incluye el texto del sistema y las definiciones de herramientas, pero no mide los datos binarios de los adjuntos. No es el recuento de Anthropic ni la cifra facturable.

Si usas `safeguards` en una ruta nativa de Anthropic compatible, espera hasta `message_stop`: el dictamen puede llegar después de `stop_reason`. Asocia cada entrada de `safeguard_results` a su `tool_use_id`. Respeta las denegaciones y los permisos de Claude Code. La ausencia de dictamen no significa autorización.

## Si el modelo no aparece en `/model`

`CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY=1` activa el descubrimiento en Claude Code. El selector filtra los ID que contienen `claude` o `anthropic`. Si `/v1/models` muestra un combo con otro nombre, puedes elegirlo directamente con `claude --model my-route`. Comprueba por separado que admite las herramientas y los documentos que necesitas.

[Referencia de Claude Code](https://github.com/ByKitsune/kitsune-router/blob/master/docs/INTEGRATIONS.md#claude-code) · [Migración](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md)
