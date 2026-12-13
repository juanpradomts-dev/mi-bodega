# Plan de investigación — app de inventario para la bodega

Fecha: 2026-12-12 (America/Lima).

## Pregunta

¿Cuál es la forma más simple y confiable de que una bodeguera registre y controle sus productos escaneándolos con el celular, como en Tambo, sin pagar licencias ni montar un servidor?

## Qué había que averiguar

1. **Qué se escanea.** Los productos de bodega traen código de barras EAN-13 o EAN-8 impreso de fábrica, no QR. Tambo también lee códigos de barras. La app debe leer los dos tipos, y para lo que no trae código (pan, granel, menudeo) tiene que poder darle uno propio.
2. **Con qué se lee en el navegador del celular.** Se compararon librerías por mantenimiento, licencia y soporte de EAN.
3. **Qué sistemas completos existen en GitHub** y si conviene adoptarlos o tomar ideas.
4. **Dónde viven los datos** sin servidor ni mensualidad.
5. **De dónde sale el nombre del producto** al escanear algo nuevo.

## Hallazgos (verificados el 12-dic con `gh api` y npm)

| Proyecto | Estado | Decisión |
|---|---|---|
| [Sec-ant/barcode-detector](https://github.com/Sec-ant/barcode-detector) | MIT, 249 ★, actualizado el 11-dic-2026; ZXing-C++ en WebAssembly; lee EAN-13, EAN-8, UPC, Code 128 y QR | **Usado** como lector (v3.2.6, copiado a `vendor/` para que funcione sin internet) |
| [mebjas/html5-qrcode](https://github.com/mebjas/html5-qrcode) | Apache-2.0, 6,2 mil ★, pero según comparativas de 2025 casi sin mantenimiento | Descartado |
| [grocy/grocy](https://github.com/grocy/grocy) | MIT, 9,7 mil ★; inventario con código de barras | Necesita servidor PHP. **Se tomaron ideas**: movimientos de stock (entrada, venta, ajuste) y búsqueda del nombre por código |
| [opensourcepos/opensourcepos](https://github.com/opensourcepos/opensourcepos) | 4,5 mil ★; punto de venta PHP + MySQL | Demasiado pesado para un celular |
| [tasmon/OpenPOS](https://github.com/tasmon/OpenPOS) | GPL-3.0, 2 ★; PWA offline con IndexedDB | **Se tomó la idea** de guardar en el teléfono con respaldo en archivo; no se copió código |
| Odoo, Xelera, Siigo | ERP abierto o comerciales peruanos | Fuera de alcance (costo o complejidad) |
| [Open Food Facts](https://world.openfoodfacts.org) | Base abierta de productos por código | **Usado** para sugerir el nombre del producto nuevo (si no está, se escribe a mano) |

## Decisión de arquitectura

- **App web instalable (PWA)**: se abre en el navegador del celular, se instala como app y funciona sin internet.
- **Base de datos en el propio celular (IndexedDB)**: productos, movimientos y ventas. Sin servidor, sin cuenta, sin costo.
- **Respaldo**: un botón descarga todo en un archivo (y otro en Excel/CSV). Se recomienda hacerlo cada semana.
- **Necesita HTTPS** para usar la cámara: se publica gratis en GitHub Pages (con permiso de JP).

## Límites asumidos en la v1

- Un solo celular. Para ver los datos desde dos celulares a la vez haría falta una base en la nube (fase 2, por ejemplo Supabase).
- No emite boletas ni se conecta con SUNAT.
