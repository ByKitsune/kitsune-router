# Integración con Codex CLI

Codex CLI usa la API **Responses**. El identificador de proveedor en TOML es `kitsunerouter`, sin el guion del comando `kitsune-router`. [Inicia el gateway](/es/getting-started/quick-start/) y guarda una clave emitida por **Endpoint → API Keys** en `KITSUNE_ROUTER_API_KEY` en el entorno del proceso que ejecuta Codex.

## Configuración

Haz una copia privada de `~/.codex/config.toml`. Si utilizas `CODEX_HOME`, edita `config.toml` en ese directorio. Integra las dos primeras opciones en el nivel superior, antes de las tablas. Si ya existe `[model_providers.kitsunerouter]`, edítala en lugar de duplicarla. Sustituye `my-route` por el ID exacto de una ruta disponible o [crea el combo](/es/features/combos/).

```toml
model_provider = "kitsunerouter"
model = "my-route"

[model_providers.kitsunerouter]
name = "Kitsune Router"
base_url = "http://127.0.0.1:20128/v1"
wire_api = "responses"
env_key = "KITSUNE_ROUTER_API_KEY"
```

Para usar un servidor remoto, sustituye la base por tu propia URL HTTPS con `/v1`. No copies credenciales de otro destino. La opción `env_key` nombra una variable del cliente; no genera la clave.

## Si usas el panel

En el código fuente posterior a 1.1.2, **CLI Tools → Codex** usa `CODEX_HOME` si lo defines también para el proceso del gateway local. Ambos procesos deben apuntar al mismo directorio real y existente, no a un enlace simbólico. Si cambias solo el modelo y mantienes la URL, el panel puede conservar la credencial guardada.

Al elegir una clave nueva, el panel puede escribir una cabecera `Authorization` fija en el archivo. Protégelo y no mezcles ese método con `env_key`. No borres `auth.json`, los demás proveedores ni los perfiles de agentes para corregir un error de configuración.

## Límites y compactación en `master`

- Si una prueba de generación HTTP con el proveedor Codex devuelve `400 invalid_output_budget`, revisa el límite de salida. El mínimo explícito es de **16 tokens**. El gateway envía `max_output_tokens` sin aumentar el valor ni añadir uno si lo omites. No es un tope de gasto.
- Para compactar el historial en una ruta compatible, `POST /v1/responses/compact` admite una sola entrega en JSON, sin streaming. En V2, `compaction_trigger` va al final de `input` en `/v1/responses`. Conserva el historial hasta recibir un elemento `compaction` completo con `encrypted_content` no vacío. Mantén ese elemento intacto y no repitas automáticamente una compactación de resultado incierto.
- `POST /v1/responses/input_tokens` requiere un modelo compatible de la API directa de OpenAI con clave de API. Para contar, envía texto o mensajes de texto en `input`, sin referencias guardadas, archivos ni controles de generación. No se sustituye por Codex OAuth, un combo, un nodo compatible ni una generación.

## Si la ruta no aparece en el selector

El selector integrado en Codex puede diferir del catálogo de `/v1/models`. Comprueba el ID en el gateway y elígelo explícitamente con `codex --model my-route` o mediante `model` en TOML.

Para GPT-6.3 Astra, `cx/gpt-6.3-astra` necesita acceso mediante Codex y `openai/gpt-6.3-astra` una conexión de API de OpenAI. Si el plan no incluye ese modelo, elige uno autorizado; no confundas este rechazo con una cuota agotada. Si una respuesta se interrumpe tras aceptarse la solicitud, comprueba el uso y las acciones ya realizadas antes de repetirla.

[Referencia de Codex](https://github.com/ByKitsune/kitsune-router/blob/master/docs/INTEGRATIONS.md#codex-cli) · [Velocidad](https://github.com/ByKitsune/kitsune-router/blob/master/docs/PROCESSING-SPEED.md) · [Migración](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md)
