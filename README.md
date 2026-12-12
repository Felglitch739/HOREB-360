# HOREB 360

POS web en español para Lavandería Horeb. La versión publicada usa Vercel y Supabase. Las sucursales visibles son Lomas y Treviño. El repositorio conserva compatibilidad con registros históricos de Sucursal 3.

## Pantallas y roles

| Acceso | Funciones |
| --- | --- |
| Mostrador | Autoservicio y encargos, catálogo, cobro completo o anticipo, pagos mixtos, seguimiento de etapas, clientes, equipos, caja y reportes. |
| Dirección | Centro de Control por sucursal, mapa operativo, finanzas y cortes, gastos e insumos, clientes y rifa, catálogo, tarifas, comprobantes y ajustes. Una cuenta de supervisión puede abrir la vista de Mostrador. |
| Modo Práctica | Disponible desde Ajustes → Manual interactivo. Incluye 44 equipos ficticios, órdenes, clientes, gastos y recorridos guiados. Sus cambios viven en memoria y se descartan al salir. |

La sesión compartida registra cobros manuales, turnos y datos del POS. El comprobante se puede abrir para impresión desde el navegador. La confirmación bancaria y de tarjeta, la telemetría LG y el envío de WhatsApp requieren integraciones o acción del personal. La interfaz de conciliación importa un CSV compatible con revisión de las coincidencias.

## Desarrollo

Usa Node.js 22 y un proyecto Supabase de pruebas.

```powershell
npm.cmd ci
if (-not (Test-Path .env.local)) { Copy-Item .env.example .env.local }
npm.cmd run dev
npm.cmd test
npm.cmd run build
```

Configura en `.env.local` la URL del proyecto de pruebas y su clave publicable antes de abrir el POS. El código mantiene un proyecto de demo como respaldo para el despliegue existente. En Supabase Auth crea cuentas de prueba y añade las filas correspondientes en `horeb_memberships`. Los roles son `operator` y `supervisor`; la membresía de cada usuario define las sucursales a las que puede acceder.

Las operaciones pasan por `horeb-operation`. La cola local conserva operaciones con el mismo identificador al reconectar y deja a la vista los rechazos que requieren revisión. Si Gastos y Ganancia detecta cambios que una versión anterior guardó solo en ese navegador, permite descargar un respaldo para conciliarlo. Las muestras viven en Modo Práctica.

## Actualización del backend

La migración transaccional tiene que aplicarse antes de desplegar `horeb-operation` y `horeb-night-closing`. En staging, prueba orden, cliente, gasto, reintento, corte, restauración y un rechazo controlado. Las funciones realizan su propia validación de sesión. Aplica también la migración que permite guardar cierres sin arqueo antes de actualizar las funciones. Programa el cierre por separado mediante un invocador de confianza con verificación de hora en `America/Matamoros`. Si cierra un turno abierto, el efectivo esperado se conserva y el efectivo contado y la diferencia quedan sin valor.

El estado operativo todavía utiliza un documento JSON por sucursal. Los registros centrales de clientes, lealtad, rifa y cierres viven en tablas independientes. Antes del piloto con dinero real, valida permisos, recuperación y periféricos. Configura cualquier secreto del proveedor en el backend.

## Manual interactivo

El **Manual interactivo**, en Ajustes, lee de manera opcional cada paso con la voz natural en español disponible en el navegador (con prioridad para voces `es-MX` / neurales a velocidad de 0.92) y conserva las instrucciones escritas si el dispositivo carece de una voz en español.


## Referencias de diseño

- [Custom-POS (MIT)](https://github.com/TiredofSleep/Custom-POS) sirvió como referencia para reportes de sucursales.
- [Olgax POS (MIT)](https://github.com/OLGAX-com/olgax-pos) sirvió como referencia para pagos divididos.

## Administración de usuarios

En Dirección → Usuarios, la cuenta propietaria puede dar de alta empleados y administradores, asignar un rol por sucursal y retirar o restablecer el acceso. Quitar todo acceso conserva la cuenta y su historial. Las operaciones compartidas siguen usando las membresías vigentes. Una copia que ya se descargó a un dispositivo sin conexión solo se actualiza cuando vuelve a comunicarse con el servidor.

Para habilitar el panel, aplica la migración de propietario, despliega la función `horeb-staff` con validación de sesión dentro de la función y configura una fila en `public.horeb_owner` desde el entorno administrativo. El propietario debe tener una cuenta en Auth y una membresía de supervisión. La asignación del propietario usa el UUID de Auth. El panel permite crear cuentas con contraseña inicial y el personal puede cambiarla en Ajustes.
