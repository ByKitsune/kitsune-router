# Integración con Cursor

Para usar **Cursor como cliente**, elige la opción de API personalizada compatible con OpenAI que admita tu versión. Esto es distinto de configurar Cursor como proveedor en Kitsune Router. No concede una suscripción ni habilita todas las funciones alojadas del editor.

[Inicia el gateway](/es/getting-started/quick-start/), conecta un proveedor autorizado y copia el ID de una ruta de `/v1/models`. Conserva los demás ajustes del editor.

```text
Base URL: http://127.0.0.1:20128/v1
API key: clave activa de Endpoint → API Keys
Model: ID exacto del modelo o nombre del combo
```

## Si Cursor no llega al gateway

Prueba una conversación breve con el modelo personalizado y comprueba si aparece actividad en **Usage**. Si `curl` funciona en tu equipo pero Cursor no conecta, comprueba dónde se ejecuta esa función del editor. En un servidor de Cursor, `127.0.0.1` no apunta a tu equipo. Usa una [entrada HTTPS autenticada](/es/deployment/cloud/) que administres tú; no abras el panel a Internet para resolverlo.

Si llega el texto pero fallan imágenes, documentos o herramientas, comprueba la capacidad concreta del modelo y del cliente. Una ruta de chat no garantiza que las funciones del agente sean compatibles.

## Si Cursor es el proveedor

En el código fuente actual, el transporte nativo de Cursor puede devolver llamadas a herramientas declaradas por el cliente. El cliente debe ejecutarlas con los permisos correspondientes y enviar los resultados con sus ID originales. El gateway no ejecuta las herramientas del editor por ti. Si la respuesta se corta, comprueba primero qué acciones se realizaron para no duplicarlas.

Si recibes `unsupported_parameter` en `master`, mira el campo `param`. La ruta nativa de Cursor rechaza controles explícitos de razonamiento como `reasoning_effort`, `enable_thinking` y `thinking_budget`, incluso `enable_thinking: false`. Si necesitas imponer ese ajuste, elige una ruta que lo admita. Cambiar la clave no corrige el parámetro.

[Transporte de Cursor](https://github.com/ByKitsune/kitsune-router/blob/master/docs/ARCHITECTURE.md#cursor-agentservice-input-and-tool-handoff) · [Otros clientes](/es/integration/other-tools/) · [Diagnóstico](/es/troubleshooting/)
