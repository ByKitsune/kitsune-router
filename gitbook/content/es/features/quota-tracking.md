# Cuota y uso

**Usage** muestra el uso registrado por el gateway. **Quota Tracker** muestra las ventanas y los reinicios de cuota que comunica el proveedor. Para comprobar lo que debes pagar, consulta la factura del proveedor.

## Interpretación

- En **Endpoint → API Keys → Show usage** compara el día de hoy, los últimos 30 días y todo el historial conservado por clave. Filtra con **Key ID**, no con la clave secreta. El esquema 8 mantiene la atribución al renovar una clave bajo el mismo ID.
- Si el proveedor solo comunica 72 tokens en total, no puedes deducir cuántos corresponden a entrada o salida. Si las tarifas son distintas, el coste puede quedar sin determinar. Un cero medido no es un dato ausente. Si hay solicitudes sin precio, `cost` puede ser `null` aunque el subtotal de `costCoverage.totalCost.knownCost` sea cero.
- La tarifa depende de la [velocidad entregada](https://github.com/ByKitsune/kitsune-router/blob/master/docs/PROCESSING-SPEED.md), que puede diferir de la solicitada. Un crédito de suscripción no equivale a un cargo de API en dólares. Cancelar una solicitud no garantiza que se anule el cargo.

## Consultar una clave por fechas

En `master`, después de 1.1.2, abre **Usage → Overview**. Pulsa el calendario **Custom**, rellena **Start Date** y **End Date** y pulsa **Apply**. Elige entre 1 y 60 días consecutivos, ambos extremos incluidos, según la zona horaria del gateway. Para consultar un solo día, repite la fecha. El intervalo puede terminar hoy, pero no en el futuro.

Abre **Select API key** y pulsa el nombre de la clave para filtrar el gráfico, los desgloses y la actividad por su ID. El informe cuenta las solicitudes conservadas que pueden atribuirse a esa clave. La vista global puede incluir resúmenes diarios antiguos sin ese detalle, por lo que no siempre coincide con la suma de las claves actuales.

Si automatizas el informe, usa la sesión del panel o la cabecera de la CLI `x-kitsune-router-cli-token`, no la clave de inferencia. Envía `keyId` y las dos fechas `startDate` y `endDate` en formato `YYYY-MM-DD`, sin `period` ni `view`. `GET /api/usage/keys` devuelve la lista `keys`; `GET /api/usage/stats` devuelve totales y desgloses. La opción `view=summary` es exclusiva del primer endpoint y se usa sin fechas ni período. [Ejemplos de informes por clave](https://github.com/ByKitsune/kitsune-router/blob/master/docs/OPERATIONS.md#per-key-usage-reports)

## Reservar cuota

En **Providers**, edita una conexión de Codex o Claude Code y abre **Account usage limits**. Puedes fijar un porcentaje de uso para la ventana de cinco horas y otro para la semanal. Deja vacío el campo que no quieras limitar. Con un límite del 50 %, la cuenta deja de seleccionarse cuando el proveedor indica que ya se consumió la mitad de esa asignación.

Si no se puede comprobar una ventana limitada, el gateway omite la cuenta. Las solicitudes simultáneas y los datos retrasados pueden hacer que el consumo real supere el umbral. **Hide connection** solo oculta la fila de Quota Tracker en ese navegador; usa **Hidden connections** para recuperarla. Para detener el enrutamiento, [pausa o desactiva la conexión](/es/features/smart-routing/).

En `master`, la comprobación automática **Auto-ping** es opcional para cuentas OAuth aptas de Claude y Codex. Puede enviar una generación de pago y omite las cuentas con límites de consumo configurados. Que termine correctamente no demuestra que se haya abierto una ventana nueva ni equivale a canjear un crédito de reinicio.

Usar un crédito de reinicio de Codex es irreversible. Al confirmar, se selecciona el crédito válido que vence antes. Si no está disponible, no se sustituye por otro. Si la respuesta se interrumpe, comprueba el saldo y la cuota en el proveedor antes de repetir la acción.

## Actualización del panel

El panel vuelve a consultar las estadísticas y el gráfico del período seleccionado cuando detecta actividad confirmada o se reconecta. Si falla la consulta, revisa el período al que pertenecen los últimos datos, pulsa el control de reintento y vuelve a iniciar sesión si se solicita. Tras una actualización, recarga las pestañas que ya estaban abiertas.

La revisión del 29 de octubre de 2026 documentó que, en servidores antiguos, los cambios en totales o desgloses avisaban al panel de que debía actualizarse. Si esos datos no cambiaban, el flujo antiguo podía no detectar la actividad. No se confirmó que esa fuera la causa del problema observado en producción.

## Cobertura de precios

El catálogo de models.dev distingue productos, proveedores e identificadores exactos. Solo se usan tarifas compatibles de tokens de texto de pago por uso. El planificador intenta actualizar el catálogo cada seis horas. Una observación vale desde su captura hasta antes de que transcurran 24 horas, según la fecha de la solicitud. Un error o un HTTP 304 no prolongan su validez. `MODEL_CATALOG_SYNC=off` desactiva la actualización programada, no borra las observaciones guardadas. [Revisión del 12 de diciembre](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/2026-12-12-modelsdev-refresh.md)

Para OpenCode, consulta el panel del proveedor para comprobar la asignación de Go y los cargos. No deduzcas un cargo en efectivo de la cuota consumida ni uses una estimación de tarifa para suplir un `usage.cost` ausente.

## Comparar o actualizar estimaciones

La comparación de **Usage → Overview** muestra cuánto costarían hoy las solicitudes conservadas. Consultarla no cambia los importes registrados. La recuperación automática de precios ausentes solo usa tarifas válidas en la fecha original; no sustituye importes existentes por tarifas actuales.

En el código fuente posterior a 1.1.2, para aplicar precios actuales al historial:

1. Selecciona el período y abre **Update usage estimates**. Elige si solo quieres completar precios ausentes o también actualizar estimaciones existentes.
2. Decide si incluir los equivalentes de API de Codex y Claude Code. Registrarlos en solicitudes nuevas es una opción independiente. No son facturas de suscripción.
3. Pulsa **Preview changes** y revisa los importes y las solicitudes omitidas. Pulsa **Apply changes** solo si quieres guardar la actualización. Se conservan los precios manuales y los cargos comunicados por el proveedor. Si se interrumpe la operación, repite la vista previa para ver qué queda por actualizar.

## Persistencia y monitorización

La configuración y el uso comparten `${DATA_DIR}/db/data.sqlite`; `usage.json` y `db.json` son archivos antiguos de importación. Detén todos los procesos que escriban y respalda el directorio completo, incluidos los secretos y certificados. Los [detalles de una solicitud](/es/troubleshooting/) son opcionales: puede haber un registro de uso sin detalles de diagnóstico.

Inspecciona `/api/metrics` con autenticación antes de crear alertas. No apliques `rate()` ni `increase()` a mediciones de ventana móvil. `/api/health` no verifica los permisos del proveedor. [Guía de operación](https://github.com/ByKitsune/kitsune-router/blob/master/docs/OPERATIONS.md)
