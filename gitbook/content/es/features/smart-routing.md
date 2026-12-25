# Enrutamiento inteligente

Elige los modelos y las cuentas que puede usar cada solicitud. Kitsune Router no impone un orden por precio o tipo de suscripción ni da prioridad a ByKitsune.

## Selección y fallback

Si indicas un modelo, el gateway busca una cuenta apta de ese proveedor. No añade otros modelos por su cuenta. Para autorizar alternativas, crea un [combo](/es/features/combos/). Por ejemplo, con `my-route` configurado en orden secuencial:

```text
my-route → modelo A → cuenta apta
                    → otra cuenta de A, si el error y los límites lo permiten
         → modelo B, si procede probar otra ruta
```

## Repartir las solicitudes

En **Profile → Routing Strategy → Account selection**, revisa la estrategia global y la que tenga configurada cada proveedor. Una regla específica del proveedor puede cambiar el reparto que esperabas.

- **Automatic** prefiere las cuentas con menos solicitudes activas y desempata según prioridad y cuota. Si las solicitudes llegan de una en una, puede elegir siempre la misma cuenta.
- **Least busy** alterna entre las cuentas empatadas según el tiempo desde la última selección. Úsala si también quieres repartir llamadas consecutivas.
- **Session Sticky** favorece la continuidad de una conversación. **Fill First** elige la primera cuenta apta por prioridad y cuota, aunque ya tenga trabajo.

Una respuesta en curso cuenta como trabajo activo hasta que termina o se cancela. Cada proceso lleva su propio recuento. [Estrategias disponibles](https://github.com/ByKitsune/kitsune-router/blob/master/docs/LOAD-BALANCING.md)

## Limitar intentos o pausar una cuenta

En **Profile → Routing Strategy → Chat attempt limits**, elige un proveedor o combo y fija cuántas cuentas puede probar por modelo y durante cuántos milisegundos puede iniciar otros intentos. Si coinciden varios límites, se respeta el más restrictivo, también en los combos anidados. La ventana no corta una respuesta en curso.

En el código fuente posterior a 1.1.2, **Providers → Edit Connection → Pause routing until** permite elegir una fecha y hora futuras en la zona local del navegador. Guarda para dejar de seleccionar esa conexión. Para reanudar antes, borra el campo y guarda. La pausa no cancela lo ya enviado. Cuando vence, siguen vigentes la desactivación manual, las restricciones, las esperas por modelo y los [límites de consumo](/es/features/quota-tracking/).

## Si se interrumpe una respuesta

No repitas una solicitud cancelada ni cambies de cuenta para eludir una denegación de acceso o de política. Si recibiste parte de la respuesta o el proveedor pudo aceptar el trabajo, comprueba el uso antes de reenviar. El número de intentos no es un presupuesto monetario.

Para identificar la ruta elegida, consulta los [detalles de la solicitud](/es/troubleshooting/). `KITSUNE_ROUTER_ROUTE_HEADERS=1` expone información adicional sobre el proveedor, el modelo, el combo y los intentos en las cabeceras de respuestas compatibles. Está desactivado por defecto: actívalo solo si todos los clientes pueden conocer esos nombres. [Arquitectura](https://github.com/ByKitsune/kitsune-router/blob/master/docs/ARCHITECTURE.md)
