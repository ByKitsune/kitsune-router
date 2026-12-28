# Otros clientes y SDK

Los clientes compatibles con OpenAI usan `http://127.0.0.1:20128/v1` o una base HTTPS propia con `/v1`. El identificador del proveedor personalizado es `kitsunerouter`; `kitsune-router` es el comando. [Claude Code](/es/integration/claude-code/) añade la versión al origen y [Codex CLI](/es/integration/codex/) usa Responses.

## Python

Con el SDK de OpenAI instalado, define en el entorno privado del cliente `KITSUNE_ROUTER_API_KEY` con una clave activa de **Endpoint → API Keys** y `KITSUNE_ROUTER_MODEL` con un ID exacto de `/v1/models` o un combo configurado. El ejemplo envía una solicitud real de chat y desactiva los reintentos automáticos del SDK para no duplicar una operación de resultado incierto.

```python
import os
from openai import OpenAI

client = OpenAI(
    base_url="http://127.0.0.1:20128/v1",
    api_key=os.environ["KITSUNE_ROUTER_API_KEY"],
    max_retries=0,
)
response = client.chat.completions.create(
    model=os.environ["KITSUNE_ROUTER_MODEL"],
    messages=[{"role": "user", "content": "Responde con un saludo breve."}],
)
print(response.choices[0].message.content)
```

Las variables no crean una clave ni habilitan un modelo. La generación puede tener coste. Si solo quieres comprobar la conexión, empieza por [salud y catálogo](/es/getting-started/quick-start/).

## OpenCode

En **CLI Tools → OpenCode**, selecciona el destino, la clave del gateway y los modelos. Suministra la variable de la clave al proceso que ejecuta el servidor de OpenCode. Haz una copia privada de la configuración antes de editarla.

- **V1:** usa `provider.kitsunerouter` con `npm` y `options`.
- **V2:** usa `providers.kitsunerouter` con `package` y `settings`. No mezcles ambos esquemas en la misma definición.
- Si existen `opencode.json` y `opencode.jsonc` a la vez, decide cuál conservar como configuración activa y resuelve la ambigüedad antes de aplicar cambios. No sustituyas los ajustes de modelos, agentes o MCP por el ejemplo completo.

Ejecuta `opencode models` para comprobar los nombres registrados. Si creaste el combo `my-route`, el nombre en OpenCode es `kitsunerouter/my-route`. Si la ruta contiene más barras, conserva el ID completo después de `kitsunerouter/`. [Ejemplos V1 y V2](https://github.com/ByKitsune/kitsune-router/blob/master/docs/INTEGRATIONS.md#opencode)

## Pi, Hermes Agent y jcode

En `master`, después de 1.1.2, **CLI Tools** modifica los archivos del equipo donde se ejecuta el gateway, no los del navegador. Guarda una copia privada y revisa **Manual Config** antes de aplicar cambios. Si usas un directorio personalizado, configura su ruta absoluta en el entorno del gateway y del cliente.

- **Pi:** elige **Add Model** o **Add all active models**. Comprueba las entradas de texto e imagen, el razonamiento y los límites de cada ruta. Se actualiza `~/.pi/agent/models.json` o `models.json` bajo `PI_CODING_AGENT_DIR`. La configuración manual usa `$KITSUNE_ROUTER_API_KEY`; define la variable en Pi. Abre `/model` para recargar.
- **Hermes Agent:** selecciona **Hermes profile**. El perfil predeterminado está en `~/.hermes` o `HERMES_HOME`; los perfiles con nombre están en `profiles/<nombre>/`. La configuración nueva usa `KITSUNE_ROUTER_API_KEY` en el `.env` de ese perfil. No reemplaces la variable general `OPENAI_API_KEY`. Detén Hermes antes de cambiar de servidor y usa un perfil separado para el nuevo destino.
- **jcode:** elige **Default Model** y añade **Additional models**. El primer modelo es el predeterminado; puedes cambiarlo con **Set as default**. Los modelos se guardan en `~/.jcode/config.toml` o en `config.toml` bajo `JCODE_HOME`. La clave `JCODE_KITSUNE_ROUTER_API_KEY` se guarda aparte. Inicia `jcode --provider-profile kitsunerouter`.

## Clientes de Ollama Chat

Si el cliente añade `/api/chat`, usa `http://127.0.0.1:20128/v1` como base. En `master`, el destino es `POST /v1/api/chat`; no hay un alias `/api/chat` en la raíz. Envía la clave del gateway, el `model` completo y una lista no vacía de `messages`. El formato predeterminado es NDJSON, un objeto JSON por línea. Con `stream: false` recibes un solo objeto.

Espera a `done: true` y comprueba `done_reason` antes de usar una llamada a herramienta. Un `error` tardío termina el flujo sin indicar éxito. El formato Ollama no obliga a que el modelo se ejecute en tu equipo; comprueba la [ruta local](/es/providers/free/) antes de enviar contenido privado.

## Acciones nativas de Gemini

En `master`, después de 1.1.2, consulta `/v1beta/models` y los métodos admitidos por el modelo. Con una conexión de Gemini habilitada mediante clave de API, el cliente puede enviar `POST` a `/v1beta/models/{modelo}:countTokens`, `:embedContent` o `:batchEmbedContents` según el servicio. El cliente se autentica ante Kitsune con la clave del gateway, no con la del proveedor.

Para contar tokens envía `contents` o `generateContentRequest`, no ambos. Para generar vectores elige un modelo de ese tipo. Un lote admite de 1 a 100 solicitudes; si una indica su propio modelo, debe coincidir con el de la URL. No presupongas que una conexión OAuth, de Workspace o de Vertex AI admite estas operaciones.

## Vídeo con Gemini

En `master`, los ID retirados de la vista previa de Veo 3.1 en la API de Gemini devuelven `410`. Para elegir expresamente la alternativa de pago, usa una conexión directa de Gemini con clave de API y envía JSON a `POST /v1/videos/generations` con `model: "gemini/gemini-omni-1.2-flash"` y un `prompt` de hasta 8 KiB. Son opcionales `duration` (entero de 3 a 10 segundos), `aspect_ratio` (`16:9` o `9:16`) y `resolution` (`360p` o `720p`).

Esta ruta devuelve el MP4 terminado en `data[0].url`, integrado en la respuesta, con un máximo de 4 MiB decodificados y 6 MiB de JSON. No admite archivos, edición, consulta posterior de un trabajo ni claves de idempotencia. No reintentes una entrega incierta. `store: false` no garantiza que el proveedor descarte los datos.

## Edición de imágenes

En el código fuente posterior a 1.1.2, `POST /v1/images/edits` admite JSON o multipart en los destinos compatibles. Consulta `/v1/models/image` y comprueba que la ruta admite edición y, si la necesitas, una máscara. En la conversión de referencias a datos en línea, cada imagen admite hasta 10 MiB decodificados y el lote hasta 16 referencias y 32 MiB. Repetir una URL puede evitar otra descarga, pero cada aparición cuenta para los límites. Si el resultado es incierto, comprueba la operación en el proveedor antes de reenviarla.

[Referencia de SDK y clientes](https://github.com/ByKitsune/kitsune-router/blob/master/docs/INTEGRATIONS.md) · [Diagnóstico](/es/troubleshooting/) · [Migración](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md)
