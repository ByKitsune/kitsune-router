# Proveedores de suscripción y OAuth

Una suscripción al editor, un plan de programación y una cuenta de API pueden dar acceso a modelos distintos. Antes de conectar una cuenta, comprueba las condiciones del proveedor, la región y si permite el uso previsto. No hay un proveedor obligatorio ni prioridad por tipo de plan.

## Gemini CLI y Antigravity

**Usar OAuth de Gemini CLI o Antigravity desde software de terceros puede ocasionar una suspensión o la pérdida permanente de la cuenta de Google**, incluso si tu plan incluye el modelo. Usa el cliente oficial o una [clave de API de Gemini independiente](/es/providers/cheap/). Vertex AI tiene su propia autorización.

Estos perfiles OAuth están desactivados por defecto. La aceptación explícita del riesgo corresponde al operador del servidor y no constituye permiso de Google. El ajuste de inicio `KITSUNE_GOOGLE_OAUTH_RISK_ACCEPTED` selecciona `gemini-cli`, `antigravity` o ambos separados por coma. Se aplica al reiniciar y afecta a **todas las cuentas nuevas y guardadas** de los perfiles elegidos, incluidas las solicitudes en segundo plano. Importar `DATA_DIR/.env` no da ese consentimiento. [Riesgo, condiciones y controles](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/2026-12-22-js-router.md#google-oauth-risk)

Si Code Assist deniega una solicitud, comprueba por separado los permisos concedidos, el proyecto que reconoce Google y la licencia. Un rechazo a un modelo de terceros no demuestra una suspensión de toda la cuenta. En `master`, un `RESOURCE_EXHAUSTED` sin un plazo de reinicio válido puede detener la solicitud con `429`. Un rechazo por falta de créditos no autoriza a activar el consumo de pago. [Autorización de Google](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/2026-12-28-upstream-reconciliation.md#google-authorization)

## Conectar

1. Abre **Providers** en `http://127.0.0.1:20128/dashboard` y selecciona el producto que corresponda, por ejemplo Codex, Claude Code o GitHub Copilot.
2. Sigue el flujo OAuth o de código de dispositivo del proveedor. Comprueba la cuenta y la organización antes de autorizar. No compartas el código de dispositivo ni los tokens.
3. Verifica el estado y los modelos de esa conexión. Una prueba de credenciales no garantiza acceso a todos los modelos o velocidades. Una prueba de generación puede consumir cuota.
4. En el cliente usa una clave de **Endpoint → API Keys**, nunca el token de renovación del proveedor.

Para una conexión OAuth de Claude en `master`, abre **Edit Connection → Account usage limits** y marca **Require Claude usage credits to be off** si quieres excluirla salvo que una lectura reciente confirme que el uso adicional está desactivado. Si el dato falta, está desactualizado o indica que sigue activo, la cuenta no se selecciona. La facturación se cambia en Claude. Este control no concede permiso para usar clientes de terceros ni garantiza que no haya cargos.

## Si la cuenta deja de responder

- **Credencial revocada:** vuelve a autorizar esa conexión. No borres la base de datos ni las demás cuentas.
- **Restricción, suspensión o verificación obligatoria:** detén las solicitudes y consulta el portal oficial o al administrador de la organización. Volver a iniciar sesión no levanta una restricción confirmada de la cuenta. No repitas el intento con otra identidad.
- **Modelo no incluido en el plan:** comprueba el ID y el producto. Que Codex no admita un modelo concreto no implica que se haya agotado la cuota o que toda la cuenta esté bloqueada.
- **Cuota sin verificar:** revisa las ventanas de cinco horas y semanal si fijaste límites para Codex o Claude Code. Una cuenta con límites puede quedar fuera del enrutamiento hasta que se compruebe el consumo.
- **Uso adicional de Claude:** un rechazo limitado a un modelo que requiere créditos adicionales no implica que se haya agotado toda la cuota. En cambio, un límite confirmado de la ventana compartida de cinco horas o semanal puede afectar a otros modelos.

La velocidad elegida puede aumentar el consumo. El equivalente de API en dólares no es la factura de suscripción. [Cuota y uso](/es/features/quota-tracking/) · [Opciones locales](/es/providers/free/)

Protege los secretos OAuth y sus copias durante la [migración](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md). No se garantiza el cifrado en reposo de todas las credenciales.
