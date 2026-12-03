# Despliegue local

**Kitsune Router 1.1.0**. Consulta la etiqueta de la versión, el paquete npm exacto y la imagen etiquetada antes de instalar. [GitHub Release v1.1.0](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.0) · [@bykitsune/router@1.1.0](https://www.npmjs.com/package/@bykitsune/router/v/1.1.0) · [ghcr.io/bykitsune/kitsune-router:1.1.0](https://github.com/orgs/ByKitsune/packages/container/package/kitsune-router)

El panel y la API comparten el puerto **20128**. El launcher de npm requiere Node.js 22.19.0 o posterior. Para ejecutar desde el código fuente, usa Bun.

**Registro histórico de 1.0.2; no determina el estado de 1.0.6:** Dashboard y API comparten **20128**, no 3000. Runtime 1.0.2 sigue `65c8b97d`; contenedor publicado **en privado**, acceso anónimo pendiente y npm bloqueado. Usa [fuentes](/es/getting-started/installation/) con Node.js >=22.19.0 o [contenedor privado autorizado](/es/deployment/cloud/). El launcher de 1.0.2 se condicionaba a publicación/readback npm.

- Dashboard: `http://localhost:20128/dashboard`
- API: `http://localhost:20128/v1`
- Health: `http://localhost:20128/api/health`
- Estado: `~/.kitsune-router` o `%APPDATA%\kitsune-router`

```bash
DATA_DIR=/absolute/private/path kitsune-router
```

`DATA_DIR` explícito manda y no se mueve. Detén con launcher o `Ctrl+C`, sin procesos escritores concurrentes ni comandos kill amplios. Respalda todo el estado detenido: SQLite, secretos, identidad, auth y certificados. No restaures encima de datos activos ni relajes permisos.

La migración verifica/copia `~/.zenrouter`/`~/.9router` detenidos, conserva originales y no sobrescribe destinos. [Guía](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md). Conserva sales y raíces confiables. Define contraseña fuerte; usa rutas absolutas en fuentes y consulta [operación](https://github.com/ByKitsune/kitsune-router/blob/master/docs/OPERATIONS.md) y `.env.example`, no recetas antiguas Node 20/`db.json`.
