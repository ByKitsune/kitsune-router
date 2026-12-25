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

## Acciones nativas de Gemini

En `master`, después de 1.1.2, consulta `/v1beta/models` y los métodos admitidos por el modelo. Con una conexión de Gemini habilitada mediante clave de API, el cliente puede enviar `POST` a `/v1beta/models/{modelo}:countTokens`, `:embedContent` o `:batchEmbedContents` según el servicio. El cliente se autentica ante Kitsune con la clave del gateway, no con la del proveedor.

Para contar tokens envía `contents` o `generateContentRequest`, no ambos. Para generar vectores elige un modelo de ese tipo. Un lote admite de 1 a 100 solicitudes; si una indica su propio modelo, debe coincidir con el de la URL. No presupongas que una conexión OAuth, de Workspace o de Vertex AI admite estas operaciones.

## Edición de imágenes

En el código fuente posterior a 1.1.2, `POST /v1/images/edits` admite JSON o multipart en los destinos compatibles. Consulta `/v1/models/image` y comprueba que la ruta admite edición y, si la necesitas, una máscara. En la conversión de referencias a datos en línea, cada imagen admite hasta 10 MiB decodificados y el lote hasta 16 referencias y 32 MiB. Repetir una URL puede evitar otra descarga, pero cada aparición cuenta para los límites. Si el resultado es incierto, comprueba la operación en el proveedor antes de reenviarla.

[Referencia de SDK y clientes](https://github.com/ByKitsune/kitsune-router/blob/master/docs/INTEGRATIONS.md) · [Diagnóstico](/es/troubleshooting/) · [Migración](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md)
