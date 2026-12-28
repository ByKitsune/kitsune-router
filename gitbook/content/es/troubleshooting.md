# Solución de problemas

Identifica primero qué se está ejecutando: el [paquete 1.1.2](/es/getting-started/installation/), un contenedor con un digest concreto o una compilación de `master`. Las compilaciones posteriores a la etiqueta pueden mostrar el mismo número de versión. Anota el commit, la hora, la ruta y el error sin datos privados.

## Inicio y migración

- **El lanzador no arranca.** Comprueba `bun --version` (mínimo 1.4.4), `bun pm -g ls` y, si lo instalaste globalmente, `kitsune-router --check-install`. La última orden comprueba los archivos, no la conexión al proveedor. Para Docker, comprueba [la etiqueta, el acceso a GHCR y la plataforma](/es/deployment/cloud/).
- **Puerto ocupado.** El panel y la API comparten 20128. Identifica qué servicio escucha y detenlo de forma ordenada si procede. No cierres todos los procesos de Bun.
- **Falla el acceso al panel desde el código fuente.** Comprueba que se cargó el archivo privado correcto y que `JWT_SECRET` tiene al menos 32 caracteres. No regeneres secretos de una instalación existente. Tras cambiar la contraseña o restaurar la base, vuelve a iniciar sesión.
- **El estado parece vacío.** Detén el servicio y comprueba el usuario, la ruta absoluta de `DATA_DIR` y el montaje (`/app/data` por defecto en Docker). El servidor independiente cambia de directorio. No inicialices otras credenciales sobre la instalación que intentas recuperar.
- **La migración se detiene.** Para los procesos antiguos y sus auxiliares. Comprueba el espacio, los permisos y la integridad del origen y del destino. La actualización necesita una copia verificada mediante `bun:sqlite`. No borres bloqueos, archivos WAL ni marcas de migración. En Linux, si no puedes verificar qué proceso tiene abierta la base, conserva los datos en su ubicación con `DATA_DIR` absoluto tras detener y respaldar todo, o solicita una revisión de permisos. [Recuperación](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md)

## Cliente

```bash
curl -i http://127.0.0.1:20128/api/health
curl -i http://127.0.0.1:20128/v1/models \
  -H "Authorization: Bearer ${KITSUNE_ROUTER_API_KEY:?Falta la clave del gateway}"
```

| Síntoma | Qué hacer |
| --- | --- |
| `/api/health` devuelve 503 | Comprueba el almacenamiento local y el registro de arranque antes de cambiar de proveedor. |
| `/v1/models` devuelve 401 | Usa una clave activa de **Endpoint → API Keys**, no la contraseña del panel, el ID de la clave ni un token OAuth del proveedor. |
| Ruta inexistente, 404 o 410 | Comprueba la base del cliente y el ID exacto del servicio. [Claude Code](/es/integration/claude-code/) añade `/v1/messages`; [Codex](/es/integration/codex/) usa `/v1` y Responses. Revisa las retiradas de modelos y los miembros de cada combo. |
| Parámetro o adjunto rechazado | Identifica el campo y selecciona una ruta compatible con ese formato. No elimines documentos ni modifiques límites de pago sin revisar la solicitud. |
| `415` al enviar JSON a `master` | Comprueba `Content-Encoding` en el cliente y el proxy. Envía JSON sin comprimir o usa una sola codificación: `gzip`, `x-gzip` o `zstd`. No las combines. Con `zstd`, la ventana no puede superar 8 MiB. |
| `503` con `Retry-After: 1` durante una carga | En el servidor independiente de `master`, revisa el [presupuesto de cargas simultáneas](/es/deployment/cloud/). Reduce el número de cargas en paralelo antes de ampliar el límite. No confundas este rechazo de entrada con la cuota del proveedor. |
| Acceso denegado por el proveedor | Consulta el motivo en **Providers**. Reautoriza una credencial revocada. Ante una suspensión, una política de la organización o una restricción regional, detén el tráfico y consulta al proveedor. No cambies de identidad ni de proxy para repetirlo. |
| 429 o 503 durante la generación | Comprueba la cuota, los límites de la cuenta y la capacidad del servicio. Respeta `Retry-After` cuando se permita reintentar. Con `x-should-retry: false` no repitas la petición automáticamente. |

## La respuesta se corta o faltan detalles

Aunque la respuesta HTTP empiece con 200, el flujo puede terminar con un error. Si ya hubo salida, una llamada a una herramienta o un posible cargo, consulta el estado de la operación y el uso antes de repetirla. Esto también se aplica a las imágenes y a las solicitudes canceladas.

En el código fuente posterior a 1.1.2:

1. Conserva `x-request-id`. En **Console log**, abre el enlace de la solicitud o pega el ID exacto en **Usage → Details → Request ID**, respetando mayúsculas y minúsculas. Desmarca **Only non-zero usage** para ver también rechazos tempranos.
2. Compara los intentos, el recorrido del combo y el modelo elegido. Puedes filtrar por **Account ID** y **HTTP status**. Los detalles son metadatos opcionales, no una copia de la conversación. Si no se registraron, revisa **Settings → Observability** para futuras solicitudes. `OBSERVABILITY_ENABLED` prevalece sobre `ENABLE_REQUEST_LOGS` y sobre la preferencia del panel.
3. Para distinguir la preparación de la espera de cabeceras del proveedor, activa `KITSUNE_ROUTER_REQUEST_TIMING=1` y reinicia el servicio. Esos tiempos no miden la llegada del primer token. Revisa los [plazos de cada fase](https://github.com/ByKitsune/kitsune-router/blob/master/docs/OPERATIONS.md#transport-budgets) antes de ampliar ninguno.
4. Para investigar un corte, `KITSUNE_ROUTER_STREAM_DIAGNOSTICS=1` añade al registro un resumen `STREAM` al terminar el flujo SSE o NDJSON, sin el contenido de los eventos. Que el servidor haya puesto en cola el último evento no demuestra que el cliente lo haya recibido.

Si el flujo de Chat o Google parece vacío desde el principio, `KITSUNE_ROUTER_STREAM_PREFLIGHT_MS` permite comprobar el inicio del flujo SSE antes de enviar el estado HTTP 200. Está desactivado por defecto y admite hasta 1000 ms. Puede retrasar el primer evento y no autoriza a repetir una generación de resultado incierto.

Si activas registros en archivos, `KITSUNE_ROUTER_LOG_OMIT_SENSITIVE_HEADERS=1` omite los nombres de cabeceras sensibles y de control en los registros nuevos. No protege archivos antiguos. Para [informar de un problema](https://github.com/ByKitsune/kitsune-router/issues), prepara una reproducción mínima con datos ficticios, sin conversaciones, cookies, claves, enlaces firmados, archivos `.env`, certificados ni directorios privados. [Diagnóstico seguro](https://github.com/ByKitsune/kitsune-router/blob/master/docs/OPERATIONS.md#trace-a-failed-request)
