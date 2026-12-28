# Inicio rápido

Para una instalación nueva en tu equipo, necesitas **Bun 1.4.4 o posterior** y una contraseña segura en `INITIAL_PASSWORD` en el entorno privado del lanzador. Si tienes datos de otra versión, [detén los procesos y haz una copia completa antes de instalar](/es/getting-started/installation/).

Inicia la [versión publicada 1.1.2](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.2) sin abrir el puerto a la red local:

```bash
bun --version
bunx @bykitsune/router@1.1.2 --host 127.0.0.1
```

## Configura el gateway

1. Abre `http://127.0.0.1:20128/dashboard` e inicia sesión.
2. En **Providers**, conecta un servicio que tengas permiso para usar. Puedes elegir una [clave de API](/es/providers/cheap/), una [suscripción compatible](/es/providers/subscription/) o un [servicio local](/es/providers/free/). Antes de usar OAuth de Gemini CLI o Antigravity, revisa el riesgo de suspensión de la cuenta.
3. En **Endpoint → API Keys**, copia una clave activa del **gateway** o crea una si la necesitas. Guárdala en `KITSUNE_ROUTER_API_KEY` en el entorno privado del cliente. La variable no crea la clave. No uses ahí la contraseña del panel ni el token del proveedor.

## Comprueba la conexión

Desde otra terminal que tenga acceso a esa variable:

```bash
curl -fsS http://127.0.0.1:20128/api/health
curl -fsS http://127.0.0.1:20128/v1/models \
  -H "Authorization: Bearer ${KITSUNE_ROUTER_API_KEY:?Falta la clave del gateway}"
```

La primera consulta comprueba el servidor y su almacenamiento. En la segunda, copia el `id` exacto de una ruta de chat disponible. Una instalación sin cuentas puede mostrar rutas que no requieren credenciales. Ver un modelo o un combo en el catálogo no demuestra que tu cuenta pueda usarlo.

Si usas el código fuente posterior a 1.1.2, puedes comprobar una cuenta concreta en **Providers → Edit Connection**. **Test Connection** comprueba las credenciales cuando el proveedor lo permite. **Test Model** envía una solicitud real solo a esa conexión si es apta y puede generar cargos. Para esta prueba, escribe el ID sin el prefijo del gateway; para el cliente, conserva el `id` completo del catálogo. Si prefieres hacer una sola generación, pasa directamente al paso siguiente.

## Envía la primera solicitud

Configura en el cliente la base `http://127.0.0.1:20128/v1`, la clave del gateway y el ID que acabas de copiar. Para usar `my-route` primero debes [crear ese combo](/es/features/combos/). Envía un mensaje breve sin datos privados y comprueba la actividad en **Usage**. La generación puede consumir cuota o generar cargos.

[Codex CLI](/es/integration/codex/) usa `kitsunerouter` con Responses. [Claude Code](/es/integration/claude-code/) añade `/v1/messages` al origen sin `/v1`. Si el catálogo falla o no aparece la ruta, consulta [Solución de problemas](/es/troubleshooting/).
