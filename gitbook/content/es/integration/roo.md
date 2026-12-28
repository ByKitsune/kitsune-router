# Integración con Roo

En el perfil de Roo que vayas a usar, elige la conexión compatible con OpenAI disponible en tu versión. [Conecta primero un proveedor](/es/getting-started/quick-start/) y comprueba el modelo con `/v1/models`. Conserva los demás perfiles y permisos del editor.

```text
Base URL: http://127.0.0.1:20128/v1
API key: clave activa del gateway
Model: ID exacto del modelo o nombre de un combo creado
```

La clave es la de **Endpoint → API Keys**, no un token OAuth del proveedor. Si el perfil se ejecuta en otra máquina, sustituye la base local por tu propia URL HTTPS con `/v1`.

## Comprobar las herramientas del agente

1. Prueba el perfil con una pregunta breve sin herramientas. Comprueba en **Usage** que se utilizó el modelo previsto.
2. Pide una operación de solo lectura sobre un archivo de prueba. Revisa la acción antes de autorizarla y comprueba que Roo recibe el resultado. Una respuesta de texto correcta no demuestra que el modelo admita llamadas a herramientas.
3. Si fallan dos acciones paralelas, revisa el historial de Chat. Cada resultado debe conservar el `tool_call_id` de su llamada, aunque llegue primero la última respuesta. No completes argumentos parciales ni reemplaces un error por un resultado vacío. En `master` una asociación ambigua puede rechazarse antes de contactar con el proveedor.
4. Si el fallo solo aparece con un [combo](/es/features/combos/), comprueba las capacidades de todos los miembros y prueba la ruta directa con datos de prueba. Una alternativa puede no admitir el mismo formato de herramientas o los mismos adjuntos.

En el código fuente posterior a 1.1.2, puedes seguir los intentos de una petición en **Usage → Details** si activaste los detalles antes de enviarla. Si se corta una respuesta con llamadas a herramientas, comprueba el estado de los archivos y las acciones completadas antes de reanudar la tarea. No repitas a ciegas una escritura ni una generación de pago.

[Otros clientes](/es/integration/other-tools/) · [Diagnóstico](/es/troubleshooting/) · [Migración](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md)
