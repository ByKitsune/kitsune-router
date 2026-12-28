# Proveedores API-key y costes

La categoría histórica «económico» no indica una tarifa garantizada ni una prioridad de enrutamiento. Compara el servicio, los límites y las condiciones de tu cuenta. Una API pública, un distribuidor y un plan de programación pueden usar identificadores y precios distintos para modelos con el mismo nombre.

## Conectar una API

1. Obtén una clave por el canal oficial del proveedor. Comprueba la región, el proyecto y los permisos.
2. En **Providers**, elige el producto correcto. Si es un nodo compatible, comprueba el origen HTTPS de confianza, el prefijo de la ruta y el protocolo antes de guardar la clave. No envíes una clave privada a otra API para probarla.
3. Consulta el catálogo de esa conexión. Selecciona el servicio y el ID exactos: que exista una ruta de chat no confirma que haya una de imágenes con el mismo nombre.
4. En **Endpoint → API Keys**, copia o crea una clave del gateway para el cliente. Guarda la clave del proveedor únicamente en la conexión. Protege `DATA_DIR` y sus copias: no todas las credenciales se cifran en reposo.

## Elegir el protocolo de un modelo

En `master`, si un nodo compatible con OpenAI admite varios protocolos, edita el modelo **Chat / LLM** y abre **Upstream API**. Elige **Chat Completions** o **Responses API** para fijar el protocolo de ese modelo. **Match Chat and Responses clients** conserva el formato nativo de esos dos tipos de cliente; los demás usan el valor predeterminado del nodo.

Guarda antes de probar. El ajuste no cambia el destino, la clave ni otros modelos. Para quitarlo, elige **Provider default**. Si al guardar o eliminar el nodo recibes `409`, vuelve a cargarlo y compara los cambios antes de continuar.

En Vertex AI, confirma el proyecto, la ubicación, el editor y el ID exacto. Para los modelos de Claude compatibles necesitas una autorización de Google válida para ese proyecto, por ejemplo OAuth o las credenciales de una cuenta de servicio. Una clave de API por sí sola no permite descubrirlos ni usarlos.

## Proveedor oficial ByKitsune

Si eliges ByKitsune en el código fuente actual, abre **Providers → Connect ByKitsune**, añade una clave del [panel de claves de ByKitsune](https://bykitsune.com/dashboard?tab=keys) y pulsa **Fetch Models**. La API del proveedor usa `https://api.bykitsune.com/v1` con autenticación Bearer. En el cliente mantén la base del gateway y usa una ruta `bykitsune/<model-id>` del catálogo obtenido.

Si cambias de clave, vuelve a consultar los modelos: dos claves no tienen por qué dar acceso al mismo catálogo. La integración es opcional y no cambia el orden de tus rutas.

## Si falla una prueba

En el código fuente posterior a 1.1.2, comprobar una credencial no equivale a generar una respuesta. Si el resultado no es concluyente, revisa la URL, el servicio y la cuenta. En **Edit Connection**, **Test Model** envía una solicitud de chat a la conexión guardada si es apta, sin probar las demás cuentas. Puede generar cargos. Escribe el ID sin el prefijo del gateway, pero conserva el espacio de nombres del proveedor.

Si un nodo compatible con OpenAI solo acepta generación en flujo, activa **Force streaming upstream** para Chat Completions o Responses. El ajuste afecta a todas las claves de ese nodo. Los clientes que pidan `stream: false` siguen recibiendo una respuesta JSON. No se aplica a los modelos de vectores.

## Costes

Compara las tarifas de entrada, salida y caché vigentes en la fecha de uso. También pueden influir el contexto y la velocidad que se entregó. No conviertas un precio por imagen o por hora de audio en precio por token. Si falta la tarifa de algún componente, el subtotal conocido no es la factura completa.

Antes de sustituir un modelo retirado, comprueba también quién presta el servicio. Por ejemplo, la retirada de la API directa de imágenes de Stability AI no determina la disponibilidad ni el precio de un despliegue de terceros. En `master` las cuentas guardadas siguen visibles para administrarlas, no para generar imágenes por esa API retirada.

La compresión y las alternativas de un combo pueden cambiar el consumo, pero no fijan un presupuesto máximo. [Interpretar los costes](/es/features/quota-tracking/) · [Configurar combos](/es/features/combos/) · [Instalación](/es/getting-started/installation/)
