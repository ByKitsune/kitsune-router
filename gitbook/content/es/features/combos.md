# Combos y fallback

Un combo es una ruta con nombre que contiene los modelos elegidos. No crea cuentas, permisos ni cuota adicional.

## Crear una ruta

1. Conecta los proveedores que quieras usar y consulta `/v1/models` con una clave del gateway.
2. En **Combos**, crea una ruta de chat con un nombre único, por ejemplo `my-route`.
3. Añade los ID exactos de los modelos. Comprueba que cada destino admite los datos que vas a enviar, incluidas herramientas, imágenes o documentos. Ordena las alternativas según tus preferencias.
4. Guarda el combo. En el cliente usa el nombre del combo como valor de `model`. Por ejemplo, este es el cuerpo de una solicitud a `POST /v1/chat/completions`:

```json
{
  "model": "my-route",
  "messages": [{ "role": "user", "content": "Responde con un saludo breve." }],
  "stream": true
}
```

El ejemplo no es un archivo de importación. `my-route` no viene predefinido. Verlo en el catálogo confirma que está registrado, no que tenga ahora mismo una cuenta disponible.

## Rutas anidadas y límites

Si el primer miembro es otro combo, el enrutamiento secuencial prueba sus alternativas compatibles antes de pasar al siguiente miembro cuando el error lo permite. Evita ciclos. Una cancelación o una respuesta ya iniciada no autoriza otra generación. Los intentos pueden tener coste; un panel Fusion puede consultar varios modelos, a diferencia de las alternativas secuenciales.

En el código fuente actual, consulta `GET /v1/models/my-route` para revisar por separado el contexto, la entrada y la salida. El límite del miembro más restrictivo puede condicionar todo el combo. Si falta un dato, no presupongas que es ilimitado. Si el panel devuelve 409 al editar, recarga y compara los cambios antes de volver a guardar. Para eliminar un combo, revisa primero si otro lo usa como miembro o evaluador.

## Excluir funciones de Token Saver

En `master`, después de 1.1.2, abre **Token Saver → Combo exclusions**. Pon nombre a la regla, selecciona los combos de chat y marca las funciones que quieres omitir. Por ejemplo, puedes excluir Caveman y Ponytail de un evaluador que exige una salida estructurada sin desactivar RTK para las demás rutas.

Se acumulan las exclusiones del combo exterior y de los anidados. La regla se conserva al cambiar el nombre del combo y nunca activa una función deshabilitada. Revisa el destino de cualquier servicio de compresión antes de habilitarlo: puede recibir mensajes y resultados de herramientas.

[Enrutamiento](/es/features/smart-routing/) · [Cuota y uso](/es/features/quota-tracking/) · [Migración de combos y cuentas](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md)
