# Integración con Continue

En Continue, configura por separado el chat, el autocompletado y la generación de vectores para el índice. Los formatos de configuración cambian entre versiones. Usa los ajustes compatibles con OpenAI de tu versión y conserva los demás proveedores y fuentes de contexto.

```text
API base: http://127.0.0.1:20128/v1
API key: clave activa del gateway
Model: ID exacto de una ruta compatible con la tarea
```

Obtén la clave en **Endpoint → API Keys** y guárdala en el entorno privado del cliente, no en la configuración compartida del proyecto. Si Continue se ejecuta en otro equipo, usa tu propia base HTTPS con `/v1`.

## El chat funciona pero el índice falla

Comprueba los modelos de vectores con la misma clave que usa Continue:

```bash
curl -fsS http://127.0.0.1:20128/v1/models/embedding \
  -H "Authorization: Bearer ${KITSUNE_ROUTER_API_KEY:?Falta la clave del gateway}"
```

1. Para el chat, selecciona un ID de `/v1/models` o un [combo de chat](/es/features/combos/). Para el índice, selecciona una ruta de vectores que admita `POST /v1/embeddings`. No reutilices el nombre del modelo de chat por semejanza.
2. Si usas [Ollama Local](/es/providers/free/), verifica que el modelo exacto está instalado en el servidor de Ollama y que la conexión está activa.
3. Si eliges `nvidia/nvidia/nemotron-3.5-embed-8b` en `master`, conserva los dos prefijos. Comprueba que tu adaptador puede enviar `input_type: "passage"` al indexar y `input_type: "query"` al buscar. Si no distingue las dos operaciones, elige otro modelo compatible. El gateway no convierte los vectores de un índice anterior.
4. Prueba primero con un fragmento sin datos sensibles. Antes de indexar el proyecto entero, revisa qué proveedor recibirá el código y qué coste puede tener. Prueba el autocompletado aparte: una respuesta de chat no valida ese protocolo.

[Referencia](https://github.com/ByKitsune/kitsune-router/blob/master/docs/INTEGRATIONS.md) · [Diagnóstico](/es/troubleshooting/)
