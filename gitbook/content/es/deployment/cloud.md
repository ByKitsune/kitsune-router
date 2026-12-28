# Despliegue VPS y contenedores

El acceso remoto requiere un servidor que administres tú. No hay una instancia alojada incluida ni sincronización automática con la nube. Publica solo la entrada HTTPS autenticada y limita el acceso al panel de administración.

## Fuentes

Para un VPS, sigue la [instalación desde el código fuente](/es/getting-started/installation/) con Bun 1.4.4 o posterior. Anota el commit y entrega al servicio el `DATA_DIR` absoluto y los secretos existentes mediante un entorno privado. No los incluyas en la imagen ni en la compilación.

En `master`, después de compilar, un supervisor puede ejecutar el lanzador en primer plano, sin menú, bandeja ni reinicios internos. Desde la raíz, con el entorno del servicio ya configurado:

```bash
bun --no-env-file cli/cli.js --foreground --host 127.0.0.1 --no-browser --skip-update
```

Esta opción del código fuente posterior a 1.1.2 no actualiza el paquete publicado. Si el puerto está ocupado, identifica el servicio que lo usa antes de detenerlo.

Si administras muchas conexiones OAuth en `master`, puedes escalonar las renovaciones en segundo plano. `KITSUNE_ROUTER_BACKGROUND_REFRESH_MAX_PER_MINUTE` limita cuántas empiezan por minuto en cada proceso y `KITSUNE_ROUTER_BACKGROUND_REFRESH_JITTER_SECONDS` permite adelantarlas un número variable de segundos. Son opciones independientes; no alargan la validez de los tokens ni limitan las renovaciones durante una solicitud.

## Contenedores

La [publicación de 1.1.2 en GitHub](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.2) y la del [paquete del lanzador](https://www.npmjs.com/package/@bykitsune/router/v/1.1.2) no confirman que puedas descargar la imagen de GHCR. Comprueba la etiqueta con tu acceso al registro:

```bash
docker buildx imagetools inspect ghcr.io/bykitsune/kitsune-router:1.1.2
```

Si la inspección falla o no figura `linux/amd64`, no uses este ejemplo sin resolver antes la disponibilidad o la plataforma. Para fijar la imagen, asigna a `KITSUNE_ROUTER_IMAGE_DIGEST` el valor `sha256:…` verificado. Esa variable es solo para este ejemplo de Compose. Define también `INITIAL_PASSWORD` en un entorno privado. El montaje `./data` es para una instalación nueva; si actualizas, conserva el volumen existente.

```yaml
services:
  kitsune-router:
    image: ghcr.io/bykitsune/kitsune-router@${KITSUNE_ROUTER_IMAGE_DIGEST:?Falta el digest verificado}
    platform: linux/amd64
    stop_grace_period: 20s
    ports:
      - "127.0.0.1:20128:20128"
    volumes:
      - ./data:/app/data
    environment:
      DATA_DIR: /app/data
      INITIAL_PASSWORD: ${INITIAL_PASSWORD:?Define una contraseña segura}
      REQUIRE_API_KEY: "true"
```

Ejecuta `docker compose up -d` en el directorio del archivo y comprueba `http://127.0.0.1:20128/api/health` desde el servidor. El destino del montaje y `DATA_DIR` deben coincidir. Cambiar a un volumen vacío crea otro estado, no migra el anterior.

Antes de actualizar, detén los procesos y respalda todo el volumen privado, incluidos SQLite, secretos, identidad y certificados. No compartas la base en modo WAL entre hosts mediante NFS o SMB. Si amplías el plazo de cierre del servidor, deja a Docker al menos cinco segundos más para terminar. [Guía de Docker](https://github.com/ByKitsune/kitsune-router/blob/master/DOCKER.md) · [Migración](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md)

## Confianza

- Usa un proxy inverso de confianza, HTTPS y reglas de cortafuegos. El proxy debe añadir a `X-Forwarded-For` la IP real de la conexión entrante, no aceptar sin más la que declare el cliente. No publiques los controles de Headroom ni de MITM.
- Limita el tamaño y el tiempo de lectura de las solicitudes. Desactiva el almacenamiento en búfer de las respuestas SSE. Si el cliente recibe todo al final, compara una solicitud local con otra que pase por el proxy.
- Configura en los clientes tu propia base, por ejemplo `https://router.example.com/v1`. Claude Code usa el origen sin `/v1`. La sesión del panel no sustituye la clave de la API.

En el servidor independiente de `master`, `KITSUNE_ROUTER_HTTP_MAX_IN_FLIGHT_BODY_BYTES` limita la suma de las cargas en curso, con un margen para descomprimirlas. El presupuesto se mantiene hasta que termina cada respuesta. Si no cabe otra carga, el servidor devuelve `503` con `Retry-After: 1`. El límite está desactivado por defecto y no sustituye los límites por solicitud ni el límite de memoria del contenedor.

## Relés para proveedores

En **Proxy pools → Deploy Relay**, elige una plataforma. Deja **Additional HTTPS origins** vacío para usar el catálogo integrado. Puedes añadir hasta 32 orígenes HTTPS exactos sin rutas, consultas ni puertos personalizados. Con **Custom origins only**, incluye también los dominios que necesites para renovar tokens, consultar cuotas y descubrir modelos.

Para pasar de un relé antiguo a destinos automáticos, despliega uno nuevo, prueba el grupo con **Test proxy** y asígnalo a la conexión correspondiente. Esa prueba solo comprueba el recorrido hasta el relé. Verifica la conexión del proveedor por separado: un rechazo de destino no implica que la clave sea inválida. [Configuración del relé](https://github.com/ByKitsune/kitsune-router/blob/master/docs/OPERATIONS.md#network-workspace-and-managed-relays)
