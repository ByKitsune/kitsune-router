# Despliegue local

El panel y la API comparten el puerto **20128**. Si solo vas a usarlos en este equipo, limita la escucha a `127.0.0.1`. El lanzador puede escuchar en todas las interfaces si no indicas `--host`.

Con [Bun 1.4.4 o posterior y el lanzador 1.1.2 instalado](/es/getting-started/installation/), configura una contraseña inicial segura en el entorno privado e inicia el servicio:

```bash
kitsune-router --host 127.0.0.1
```

| Dirección local | Qué comprobar |
| --- | --- |
| `http://127.0.0.1:20128/dashboard` | Puedes iniciar sesión y ver tus conexiones. |
| `http://127.0.0.1:20128/api/health` | El servicio y el almacenamiento responden. |
| `http://127.0.0.1:20128/v1` | Usa esta base en los clientes compatibles con OpenAI. Consulta `/v1/models` con una [clave del gateway](/es/getting-started/quick-start/). |

`localhost` se refiere al equipo o contenedor donde se ejecuta el cliente. Si el cliente se ejecuta en otro sitio, configura [acceso remoto autenticado](/es/deployment/cloud/). Las solicitudes a un proveedor externo salen del equipo aunque el panel solo escuche en la interfaz local.

## Dónde se guardan los datos

Por defecto, el lanzador usa `~/.kitsune-router` en macOS y Linux o `%APPDATA%\kitsune-router` en Windows. Si no hay destino y existe una instalación antigua detenida en `~/.zenrouter` o `~/.9router`, el traslado automático verifica una copia coherente, conserva los originales y no sobrescribe datos existentes.

Para mantener la instalación en su ubicación actual, define `DATA_DIR` con la ruta absoluta **antes** de arrancar. Esa opción evita el traslado, no la actualización del esquema de `db/data.sqlite`. Si el panel parece vacío después de un cambio, detén el proceso y verifica la ruta y el usuario del servicio antes de crear cuentas nuevas.

## Parada y recuperación

Usa el menú del lanzador o `Ctrl+C` y deja que terminen las escrituras pendientes. Para actualizar o restaurar, detén también los procesos auxiliares y guarda una copia privada de todo el directorio, incluidos la base de datos, los secretos, la identidad, `auth/` y `mitm/`. Conserva las sales y los certificados de confianza. No copies solo el archivo SQLite en uso ni borres sus archivos auxiliares.

[Migración y recuperación](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md) · [Operación](https://github.com/ByKitsune/kitsune-router/blob/master/docs/OPERATIONS.md) · [Variables de entorno](https://github.com/ByKitsune/kitsune-router/blob/master/.env.example)
