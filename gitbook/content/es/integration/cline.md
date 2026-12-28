# Integración con Cline

Elige **OpenAI Compatible** en Cline para que las solicitudes pasen por Kitsune Router. Un inicio de sesión nativo puede usar directamente el servicio del editor. [Conecta un proveedor y copia una clave del gateway](/es/getting-started/quick-start/) antes de configurar el cliente.

## Configurar Plan y Act

En **CLI Tools → Cline**, selecciona el destino, la clave y un modelo de `/v1/models` o un combo ya creado. Revisa **Manual Config** antes de aplicar los cambios: el ajuste del panel configura tanto **Plan** como **Act** con el modelo elegido. Si quieres usar modelos distintos, revisa cada modo en Cline.

| Campo | Valor |
| --- | --- |
| Base de la API compatible con OpenAI | `http://127.0.0.1:20128/v1` |
| API Key | Clave activa de **Endpoint → API Keys** |
| Model ID | ID exacto del modelo o nombre del combo |

El ajuste de Cline CLI guarda `openAiBaseUrl` **sin** el `/v1` final en `~/.cline/data/globalState.json` y la clave en `~/.cline/data/secrets.json`. Haz una copia privada de ambos archivos. No sustituyas toda la configuración ni añadas otro `/v1` a una versión que ya lo agrega. Si usas la extensión en otro equipo, configura allí su perfil con una dirección HTTPS que pueda alcanzar.

## Comprobar el recorrido

Prueba una consulta breve en Plan y una operación de solo lectura en Act. Si solo uno aparece en **Usage**, compara el proveedor y el modelo de ambos modos. Si el texto funciona pero la herramienta falla, comprueba esa capacidad en la ruta elegida antes de repetir la operación. No compartas `secrets.json` al pedir ayuda.

Si además usas **Cline o ClinePass como proveedor**, en `master` el gateway extrae la respuesta de Chat de `data` cuando el proveedor indica `success: true`. No elimines campos `data` de los argumentos de una herramienta: son datos de la aplicación. El uso medido puede llegar al final del flujo. Si el proveedor indica `success: false`, no ejecutes acciones a partir del contenido anidado ni repitas el turno automáticamente.

[Referencia](https://github.com/ByKitsune/kitsune-router/blob/master/docs/INTEGRATIONS.md) · [Diagnóstico](/es/troubleshooting/)
