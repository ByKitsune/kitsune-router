# Proveedores API-key y costes

La categoría histórica «económico» no indica una tarifa garantizada ni una prioridad de enrutamiento. Compara el servicio, los límites y las condiciones de tu cuenta. Una API pública, un distribuidor y un plan de programación pueden usar identificadores y precios distintos para modelos con el mismo nombre.

## Conectar una API

1. Obtén una clave por el canal oficial del proveedor. Comprueba la región, el proyecto y los permisos.
2. En **Providers**, elige el producto correcto. Si es un nodo compatible, comprueba el origen HTTPS de confianza, el prefijo de la ruta y el protocolo antes de guardar la clave. No envíes una clave privada a otra API para probarla.
3. Consulta el catálogo de esa conexión. Selecciona el servicio y el ID exactos: que exista una ruta de chat no confirma que haya una de imágenes con el mismo nombre.
4. En **Endpoint → API Keys**, copia o crea una clave del gateway para el cliente. Guarda la clave del proveedor únicamente en la conexión. Protege `DATA_DIR` y sus copias: no todas las credenciales se cifran en reposo.

## Proveedor oficial ByKitsune

Si eliges ByKitsune en el código fuente actual, abre **Providers → Connect ByKitsune**, añade una clave del [panel de claves de ByKitsune](https://bykitsune.com/dashboard?tab=keys) y pulsa **Fetch Models**. La API del proveedor usa `https://api.bykitsune.com/v1` con autenticación Bearer. En el cliente mantén la base del gateway y usa una ruta `bykitsune/<model-id>` del catálogo obtenido.

Si cambias de clave, vuelve a consultar los modelos: dos claves no tienen por qué dar acceso al mismo catálogo. La integración es opcional y no cambia el orden de tus rutas.

## Si falla una prueba

En el código fuente posterior a 1.1.2, comprobar una credencial no equivale a generar una respuesta. Si el resultado no es concluyente, revisa la URL, el servicio y la cuenta antes de usar **Test model**: una prueba de inferencia sí puede generar cargos.

Si un nodo compatible con OpenAI solo acepta generación en flujo, activa **Force streaming upstream** para Chat Completions o Responses. El ajuste afecta a todas las claves de ese nodo. Los clientes que pidan `stream: false` siguen recibiendo una respuesta JSON. No se aplica a los modelos de vectores.

## Costes

Compara las tarifas de entrada, salida y caché vigentes en la fecha de uso. También pueden influir el contexto y la velocidad que se entregó. No conviertas un precio por imagen o por hora de audio en precio por token. Si falta la tarifa de algún componente, el subtotal conocido no es la factura completa.

La compresión y las alternativas de un combo pueden cambiar el consumo, pero no fijan un presupuesto máximo. [Interpretar los costes](/es/features/quota-tracking/) · [Configurar combos](/es/features/combos/) · [Instalación](/es/getting-started/installation/)
