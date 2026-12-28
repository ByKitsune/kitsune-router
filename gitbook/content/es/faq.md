# Preguntas frecuentes

## ¿Qué es?

Kitsune Router reúne tus proveedores de IA detrás de una API y un panel locales. Es la continuación de ZenRouter/9Router, mantenida y patrocinada por [ByKitsune](https://bykitsune.com). Una solicitud se dirige a la ruta que configures, no automáticamente al patrocinador.

## ¿Qué versión debo instalar?

La [versión 1.1.2](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.2) y el [paquete del registro npm](https://www.npmjs.com/package/@bykitsune/router/v/1.1.2) están publicados. El lanzador y el servidor usan **Bun 1.4.4 o posterior**. Para una instalación nueva en tu equipo, sigue el [inicio rápido](/es/getting-started/quick-start/). Si usas Docker, [verifica el digest y la plataforma](/es/deployment/cloud/) por separado.

¿Ves `1.1.2` pero falta una opción? La rama `master` mantiene ese número después de la publicación. Compara el commit del servidor en ejecución con el [registro de cambios](/es/changelog/). Actualizar el repositorio no sustituye un lanzador instalado ni un contenedor.

En **CLI Tools**, la versión que se indica con los datos del distribuidor es informativa. No identifica la versión instalada en tu equipo ni te autoriza a presentarte ante el proveedor como otro cliente.

## ¿Cuenta u orden obligatorio?

No necesitas una cuenta de ByKitsune. Elige las cuentas y el orden de los [combos](/es/features/combos/). Siguen vigentes los permisos, las regiones y las condiciones de cada proveedor. El uso de OAuth de Gemini CLI o Antigravity en software de terceros puede provocar la suspensión o pérdida permanente de la cuenta. Consulta las [alternativas y condiciones](/es/providers/subscription/).

## ¿Gratis o ilimitado?

La licencia MIT cubre el software, no el hardware ni las tarifas o cuotas de los proveedores. La compresión no garantiza un ahorro fijo. En [Uso](/es/features/quota-tracking/), un subtotal conocido no incluye las solicitudes sin precio; una tarifa desconocida no equivale a cero.

Para saber qué consumió una aplicación, asígnale una clave propia del gateway. En `master`, abre **Usage → Select API key** y elige su ID, no el valor secreto. Si varias aplicaciones ya compartían la misma clave, el informe por clave no puede separar su historial.

## ¿Por qué veo un modelo que no puedo usar?

El catálogo puede incluir rutas sin credenciales y combos guardados aunque en ese momento no haya una cuenta apta. Comprueba el servicio, el ID exacto, las restricciones y el estado de la conexión en **Providers**. Una prueba del modelo puede consumir cuota.

Si una ruta guardada devuelve `410`, comprueba si el proveedor retiró ese ID. Por ejemplo, en `master` los modelos Veo 3.1 de vista previa retirados de la API de Gemini no se sustituyen automáticamente por una generación de pago con Gemini Omni. Revisa el formato, los permisos y el coste antes de elegir otra ruta. [Solución de problemas](/es/troubleshooting/)

## ¿Qué cambia?

El paquete se llama `@bykitsune/router`, el comando es `kitsune-router` y el identificador de proveedor en las herramientas es `kitsunerouter`. No confundas ese identificador con la clave secreta que se emite en **Endpoint → API Keys**. Las variables propias del proyecto usan `KITSUNE_ROUTER_*` y las cabeceras, `x-kitsune-router-*`. Se conservan `/v1/*`, `/v1beta/*` y el puerto 20128. [Integraciones](/es/integration/other-tools/)

## ¿Datos y nube?

La configuración y el uso se guardan en `DATA_DIR/db/data.sqlite`. No hay sincronización automática con la nube ni servicio alojado por defecto. Los proveedores y los servicios de compresión que actives pueden recibir contenido de las solicitudes.

El esquema 8 enmascara las claves de cliente en el historial de uso, pero no cifra toda la base ni borra secretos de copias anteriores. Para exportar o restaurar desde el panel necesitas una sesión, la contraseña actual y una clave activa del gateway. Tras restaurar, vuelve a iniciar sesión. La exportación no sustituye una copia privada de todo el directorio y de los secretos externos con el servicio detenido. [Migración](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md) · [Operación](https://github.com/ByKitsune/kitsune-router/blob/master/docs/OPERATIONS.md)
