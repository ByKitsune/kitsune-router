# Opciones locales y cuotas gratuitas

Una prueba gratuita, un servicio sin autenticación y un modelo que ejecutas en tu equipo son opciones distintas. La primera puede agotarse, el segundo puede imponer límites y el tercero consume recursos de tu equipo. No necesitas una cuenta de ByKitsune para elegir entre ellas.

## Configura con cuidado

1. En **Providers**, comprueba las condiciones, la región y la cuota vigentes para el producto y la cuenta que vas a usar. Los planes históricos de Kiro, Qwen, iFlow u OpenCode no garantizan el acceso actual.
2. Si el servicio requiere autenticación, usa el método que admita ese producto. Una ruta sin credenciales del proveedor puede aparecer en `/v1/models` sin tener cuentas configuradas; el cliente sigue necesitando la clave del gateway cuando este la exige.
3. Selecciona el ID habilitado o añádelo a un [combo](/es/features/combos/) en el orden que prefieras. Si quieres evitar cargos, revisa también las rutas alternativas: una segunda opción puede ser de pago.

Si recibes un límite de cuota, respeta `Retry-After` cuando esté presente y el reinicio que indique el proveedor. Con `x-should-retry: false`, detén los reintentos automáticos. No cambies de identidad ni de proxy para eludir el límite. En la importación de modelos compatibles de `master`, un sufijo `:free` o `-free` es una pista, no una tarifa confirmada. Un [precio desconocido](/es/features/quota-tracking/) no significa que la solicitud sea gratuita.

## Ollama Local

Para generar vectores, registra y activa una conexión **Ollama Local** con la dirección accesible desde el gateway. La clave de ese proveedor es opcional. Comprueba que el servidor de Ollama tiene instalado el modelo exacto, incluida su etiqueta. `/v1/models/embedding` muestra candidatos, no un inventario del equipo. Usa `/v1/embeddings` para la solicitud; la dirección de Ollama se configura en la conexión, no en el cuerpo de la petición.

Si el gateway está en un contenedor, `127.0.0.1` apunta al contenedor, no al equipo anfitrión. Comprueba la red y el destino sin exponer el servicio a Internet.

Para chatear desde un [cliente de Ollama](/es/integration/other-tools/), no confundas el protocolo con el destino. En `master`, `/v1/api/chat` acepta el formato Ollama, pero el valor de `model` decide a qué proveedor se envía el contenido. Si necesitas que permanezca en el equipo, elige una ruta local directa y comprueba también los servicios de compresión.

## OpenCode

El prefijo `oc/` selecciona la ruta Free. El 3 de diciembre de 2026, Zen publicó nueve modelos de chat con tarifas de entrada y salida de texto de cero. Esa observación no garantiza su disponibilidad hoy. La [revisión del 22 de diciembre](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/2026-12-22-opencode-models.md) documentó que algunos identificadores dejaron de figurar en los catálogos públicos. Comprueba el ID de tu ruta guardada antes de cambiarlo.

El chat Free requiere un cliente OpenCode apto. Una prueba del panel es una conversación distinta de tu sesión de OpenCode. Si recibes `free_usage_limit`, espera al reinicio: la pausa se comparte entre los modelos y relés de Free. `rate_limit_exceeded` por sí solo no prueba que se haya agotado la cuota gratuita.

No confundas [OpenCode Zen](https://opencode.ai/zen/v1/models) con la [suscripción Go](https://opencode.ai/zen/go/v1/models). El prefijo `ocg/` identifica Go y sus tarifas de referencia miden la cuota del plan, no un cargo en efectivo. Si recibes `free_limit_go_active`, el gateway no cambia automáticamente de producto. Elige una ruta incluida en tu plan solo si quieres usarlo. [Enrutamiento](/es/features/smart-routing/)
