/* Mi Bodega — de dónde sale el precio de la ficha. Funciones puras: no tocan la pantalla ni la base de datos.
   Orden: 1) último precio usado con ese código, 2) producto parecido, 3) costo + margen. */
'use strict';
(function (raiz) {
  const redondear = (n) => Math.round(n * 100) / 100;
  const sinTildes = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

  // Margen típico de bodega por categoría, en % sobre el costo. Solo se usa si no hay datos propios.
  const MARGEN_CATEGORIA = { Abarrotes: 15, Bebidas: 25, Lácteos: 15, Golosinas: 30, Limpieza: 20, 'Aseo personal': 20, Panadería: 20, Verduras: 25, Licores: 20, Otros: 20 };
  const MIN_PARA_MARGEN = 3;      // productos con costo real que hacen falta para confiar en su margen
  const DIFERENCIA_TAMANO = 1.25; // 400 g y 500 g se comparan; 400 g y 1 kg, no

  // «Leche Gloria 400 g» → { tipo: 'g', valor: 400 }; null si el nombre no dice el tamaño.
  function tamano(nombre) {
    const t = sinTildes(nombre)
      .replace(/\b(litro|kilo) y medio\b/g, '1.5 $1')
      .replace(/\bmedio (litro|kilo)\b/g, '0.5 $1')
      .replace(/\bun (litro|kilo)\b/g, '1 $1')
      .replace(/\b(dos|tres) (litros|kilos)\b/g, (_, n, u) => `${n === 'dos' ? 2 : 3} ${u}`);
    const m = t.match(/(\d+(?:[.,]\d+)?)\s*(kilos?|kg|gramos?|grs?|g|litros?|lts?|l|ml|cc|cl)\b/);
    if (!m) return null;
    const n = parseFloat(m[1].replace(',', '.')), u = m[2];
    if (!(n > 0)) return null;
    if (/^k/.test(u)) return { tipo: 'g', valor: n * 1000 };
    if (/^g/.test(u)) return { tipo: 'g', valor: n };
    if (u === 'ml' || u === 'cc') return { tipo: 'ml', valor: n };
    if (u === 'cl') return { tipo: 'ml', valor: n * 10 };
    return { tipo: 'ml', valor: n * 1000 };
  }

  // Cuántas unidades trae el paquete: «six pack», «pack 4», «x 12», «12 unidades». «x 400 g» es tamaño, no paquete.
  function unidadesPaquete(nombre) {
    const t = sinTildes(nombre);
    if (/\bsix ?pack\b/.test(t)) return 6;
    const m = t.match(/\bpack (?:de |x ?)?(\d+)\b/) || t.match(/\b(\d+) ?(?:pack|unidades|unid|und|un)\b/)
      || t.match(/\bx ?(\d+)\b(?![.,]\d)(?!\s*(?:kilos?|kg|gramos?|grs?|g|litros?|lts?|l|ml|cc|cl)\b)/);
    return m ? +m[1] : 1;
  }

  const VACIAS = new Set(['con', 'sin', 'para', 'del', 'los', 'las', 'por', 'una', 'uno', 'kilo', 'kilos', 'litro', 'litros', 'medio', 'gramos', 'grs',
    'unidades', 'unid', 'und', 'pack', 'six', 'bolsa', 'botella', 'lata', 'caja', 'sobre', 'frasco', 'paquete']);
  const palabras = (nombre) => new Set(sinTildes(nombre).split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !/\d/.test(w) && !VACIAS.has(w)));

  const mismaEmpresa = (a, b) => /^\d{12,13}$/.test(a) && /^\d{12,13}$/.test(b) && a.padStart(13, '0').slice(0, 7) === b.padStart(13, '0').slice(0, 7);

  // Producto parecido de su inventario: misma empresa o marca, dos palabras en común, tamaño similar y la misma forma de venta.
  // Es estricto a propósito: es mejor no sugerir que poner el precio de otra cosa.
  function buscarParecido(nuevo, productos) {
    const pn = palabras(nuevo.nombre), tn = tamano(nuevo.nombre), un = unidadesPaquete(nuevo.nombre);
    if (pn.size < 2) return null;
    const marca = [...palabras(nuevo.marca)];
    const unidad = nuevo.unidad || 'u';
    let mejor = null;
    for (const p of productos) {
      if (p.codigo === nuevo.codigo || !(p.precio > 0) || (p.unidad || 'u') !== unidad) continue;
      if (nuevo.categoria && p.categoria && sinTildes(nuevo.categoria) !== sinTildes(p.categoria)) continue;
      const pp = palabras(p.nombre);
      if (!mismaEmpresa(nuevo.codigo, p.codigo) && !(marca.length && marca.every((w) => pp.has(w)))) continue;
      const comunes = [...pn].filter((w) => pp.has(w)).length;
      if (comunes < 2 || unidadesPaquete(p.nombre) !== un) continue;
      const tp = tamano(p.nombre);
      if (!tn !== !tp) continue;
      let razon = 1;
      if (tn) {
        if (tn.tipo !== tp.tipo) continue;
        razon = Math.max(tn.valor, tp.valor) / Math.min(tn.valor, tp.valor);
        if (razon > DIFERENCIA_TAMANO) continue;
      }
      const puntos = comunes / new Set([...pn, ...pp]).size - (razon - 1);
      if (!mejor || puntos > mejor.puntos) mejor = { producto: p, puntos };
    }
    return mejor?.producto || null;
  }

  // Último precio que se usó con ese código, aunque el producto ya se haya borrado (queda en los movimientos).
  function ultimoPrecio(codigo, movimientos) {
    let u = null;
    for (const m of movimientos) if (m.codigo === codigo && m.precio > 0 && (!u || m.fecha >= u.fecha)) u = m;
    return u && { precio: u.precio, costo: u.costo || 0, costoEstimado: !!u.costoEstimado, nombre: u.nombre, fecha: u.fecha, categoria: u.categoria || '', proveedor: u.proveedor || '' };
  }

  // Margen: el que fijó la dueña; si no, la mediana de sus propios productos; si no, el típico de la categoría.
  function margenDe(categoria, productos = [], fijo = null) {
    if (fijo !== null && fijo !== undefined) return { valor: fijo, origen: 'fijo' };
    const propios = productos.filter((p) => p.costo > 0 && !p.costoEstimado && p.precio > p.costo && categoria && p.categoria === categoria)
      .map((p) => (p.precio / p.costo - 1) * 100).sort((a, b) => a - b);
    if (propios.length >= MIN_PARA_MARGEN) {
      const k = propios.length >> 1;
      return { valor: Math.round(propios.length % 2 ? propios[k] : (propios[k - 1] + propios[k]) / 2), origen: 'propio' };
    }
    return { valor: MARGEN_CATEGORIA[categoria] ?? 20, origen: 'tipico' };
  }

  // Redondea a 10 céntimos hacia arriba.
  const precioDesdeCosto = (costo, margen) => Math.ceil(redondear(costo * (1 + margen / 100)) * 10 - 1e-9) / 10;
  const costoDesdePrecio = (precio, margen) => redondear(precio / (1 + margen / 100));

  // Decide precio y costo. Devuelve precio null si ninguna fuente sabe: no se inventa.
  function sugerir({ historial, parecido, costoReal = 0, margen }) {
    if (historial) {
      const hay = historial.costo > 0;
      return { origen: 'historial', precio: historial.precio, costo: hay ? historial.costo : costoDesdePrecio(historial.precio, margen), costoEstimado: !hay || historial.costoEstimado };
    }
    if (parecido) {
      const sirve = parecido.costo > 0 && parecido.costo < parecido.precio;
      return { origen: 'parecido', precio: parecido.precio, costo: sirve ? parecido.costo : costoDesdePrecio(parecido.precio, margen), costoEstimado: true };
    }
    if (costoReal > 0) return { origen: 'costo', precio: precioDesdeCosto(costoReal, margen), costo: costoReal, costoEstimado: false };
    return { origen: null, precio: null, costo: null, costoEstimado: false };
  }

  // Nombre + marca + tamaño, sin repetir lo que el nombre ya dice («Gaseosa 2.5 coca cola» + «Coca-Cola» + «2,5L» → «Gaseosa 2,5L coca cola»).
  function armarNombre(base, marca, cantidadCruda) {
    const junto = (s) => sinTildes(s).replace(/[^a-z0-9]/g, '');
    const cantidad = String(cantidadCruda || '').split('(')[0].trim(); // «216 g (9 galletas x 24 g)» → «216 g»
    const primera = String(marca || '').split(' ')[0];
    const faltaMarca = marca && !junto(base).includes(junto(primera));
    let nombre = base, faltaCantidad = !!cantidad && !tamano(base);
    const numero = cantidad.match(/\d+(?:[.,]\d+)?/)?.[0];
    if (faltaCantidad && numero) {
      const suelto = new RegExp(`(^|\\s)${numero.replace(/[.,]/, '[.,]')}(?=\\s|$)`);
      if (suelto.test(nombre)) { nombre = nombre.replace(suelto, `$1${cantidad}`); faltaCantidad = false; }
    }
    return [nombre, faltaMarca ? marca : '', faltaCantidad ? cantidad : ''].filter(Boolean).join(' ');
  }

  const api = { armarNombre, MARGEN_CATEGORIA, tamano, unidadesPaquete, buscarParecido, ultimoPrecio, margenDe, precioDesdeCosto, costoDesdePrecio, sugerir };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else raiz.Precio = api;
})(typeof self !== 'undefined' ? self : this);
