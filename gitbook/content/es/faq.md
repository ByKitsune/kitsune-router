# Preguntas frecuentes

**Kitsune Router 1.1.0**. Consulta la etiqueta de la versión, el paquete npm exacto y la imagen etiquetada antes de instalar. [GitHub Release v1.1.0](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.0) · [@bykitsune/router@1.1.0](https://www.npmjs.com/package/@bykitsune/router/v/1.1.0) · [ghcr.io/bykitsune/kitsune-router:1.1.0](https://github.com/orgs/ByKitsune/packages/container/package/kitsune-router)

## ¿Qué es?

Gateway neutral y local-first mantenido/patrocinado por [ByKitsune](https://bykitsune.com), continuación de ZenRouter/9Router. **Your models. Your routes.** Usa tus upstreams, no envía automáticamente al patrocinador.

## ¿Está disponible 1.1.0?

Ejecuta `npm view @bykitsune/router@1.1.0 dist.integrity` para consultar el paquete en tu registro. Ejecuta `docker buildx imagetools inspect ghcr.io/bykitsune/kitsune-router:1.1.0` para comprobar el digest y la plataforma con tu acceso al registro.

**Registro histórico de 1.0.2; no determina el estado de 1.0.6:** **Contenedor publicado pero privado; npm sigue bloqueado.** Recovery `40485038668` publicó runtime inmutable `65c8b97d`, con lectura autenticada digest/proveniencia/SPDX y smoke independiente pasados. Public seleccionado por el propietario no está confirmado; grants anónimos aún HTTP 401. Usa acceso privado autorizado o fuentes, no asumas pull anónimo. npm sigue E403/readback público HTTP 404 y cambio de token no confirmado. Sin GitHub Release 1.0.2 ni producción; causa npm 1.0.1 aún desconocida. [Instalación](/es/getting-started/installation/) · [Evidencia](/es/changelog/).

## ¿Cuenta u orden obligatorio?

No requiere ByKitsune. Elige cuentas y combos; permisos, planes, regiones y términos upstream siguen aplicándose.

## ¿Gratis o ilimitado?

MIT licencia el software, no elimina costes de proveedores/hardware ni cuotas. Compresión sin ahorro fijo; estimaciones no son facturas, desconocido no es cero.

## ¿Qué cambia?

Paquete `@bykitsune/router`, comando `kitsune-router`, proveedor `kitsunerouter`, variables `KITSUNE_ROUTER_*`, cabeceras `x-kitsune-router-*`. `/v1/*`, `/v1beta/*` y 20128 no cambian; no se exige alias antiguo. [Integración](/es/integration/other-tools/).

## ¿Datos y nube?

Detén escritores y respalda todo. La migración verifica snapshot/archivos, conserva originales, no sobrescribe y respeta `DATA_DIR`. Conserva secretos, identidad, auth, sales y certificados. Sin sincronización antigua ni servicio alojado por defecto. No toda credencial tiene garantía de cifrado en reposo. [Migración](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md) · [Operación](https://github.com/ByKitsune/kitsune-router/blob/master/docs/OPERATIONS.md).

Las pruebas históricas no verifican la fuente actual; se requiere evidencia del SHA final. Sintéticos no prueban permisos ni facturación real.
