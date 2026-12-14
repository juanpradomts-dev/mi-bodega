/* Mi Bodega — inventario y ventas escaneando con el celular.
   Datos: IndexedDB en el propio teléfono. Lector: barcode-detector (ZXing-C++ WASM, MIT). */
'use strict';

// ---------- Base de datos ----------
const DB_NOMBRE = 'mi-bodega';
let db;

function abrirDB() {
  return new Promise((ok, mal) => {
    const req = indexedDB.open(DB_NOMBRE, 1);
    req.onupgradeneeded = () => {
      const d = req.result;
      const p = d.createObjectStore('productos', { keyPath: 'codigo' });
      p.createIndex('nombre', 'nombre');
      const m = d.createObjectStore('movimientos', { keyPath: 'id', autoIncrement: true });
      m.createIndex('fecha', 'fecha');
      const v = d.createObjectStore('ventas', { keyPath: 'id', autoIncrement: true });
      v.createIndex('fecha', 'fecha');
    };
    req.onsuccess = () => ok(req.result);
    req.onerror = () => mal(req.error);
  });
}

function tx(stores, modo, fn) {
  return new Promise((ok, mal) => {
    const t = db.transaction(stores, modo);
    let res;
    t.oncomplete = () => ok(res);
    t.onerror = () => mal(t.error);
    t.onabort = () => mal(t.error);
    res = fn(t);
  });
}
const pedir = (r) => new Promise((ok, mal) => { r.onsuccess = () => ok(r.result); r.onerror = () => mal(r.error); });

async function obtenerTodos(store) {
  const t = db.transaction([store], 'readonly');
  return pedir(t.objectStore(store).getAll());
}
async function obtener(store, k) {
  const t = db.transaction([store], 'readonly');
  return pedir(t.objectStore(store).get(k));
}

// Guarda un producto y, si cambia el stock, deja el movimiento.
async function guardarProducto(prod, mov) {
  prod.actualizado = new Date().toISOString();
  await tx(['productos', 'movimientos'], 'readwrite', (t) => {
    t.objectStore('productos').put(prod);
    if (mov) t.objectStore('movimientos').add({ fecha: prod.actualizado, codigo: prod.codigo, nombre: prod.nombre, ...mov });
  });
}

async function registrarVenta(items) {
  const fecha = new Date().toISOString();
  const total = redondear(items.reduce((s, i) => s + i.precio * i.cant, 0));
  await tx(['productos', 'movimientos', 'ventas'], 'readwrite', (t) => {
    const ps = t.objectStore('productos');
    const vreq = t.objectStore('ventas').add({ fecha, items, total });
    vreq.onsuccess = () => {
      const ventaId = vreq.result;
      for (const it of items) {
        t.objectStore('movimientos').add({ fecha, codigo: it.codigo, nombre: it.nombre, tipo: 'venta', cantidad: -it.cant, precio: it.precio, costo: it.costo, ventaId });
        const g = ps.get(it.codigo);
        g.onsuccess = () => {
          const p = g.result;
          if (p) { p.stock = (p.stock || 0) - it.cant; p.actualizado = fecha; ps.put(p); }
        };
      }
    };
  });
  return total;
}

// ---------- Utilidades ----------
const $ = (s) => document.querySelector(s);
const soles = (n) => 'S/ ' + (Number(n) || 0).toFixed(2);
const redondear = (n) => Math.round(n * 100) / 100;
const num = (s) => { const v = parseFloat(String(s ?? '').replace(',', '.')); return Number.isFinite(v) ? v : 0; };
const ent = (s) => { const v = parseInt(s, 10); return Number.isFinite(v) ? v : 0; };
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const diaLocal = (d) => new Date(d).toLocaleDateString('en-CA'); // AAAA-MM-DD en la hora del celular
const sinTildes = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const nivel = (p) => (p.stock <= 0 ? 'cero' : p.stock <= (p.minimo ?? 3) ? 'bajo' : '');

let avisoTimer;
function avisar(txt) {
  const a = $('#aviso');
  a.textContent = txt;
  a.classList.add('ver');
  clearTimeout(avisoTimer);
  avisoTimer = setTimeout(() => a.classList.remove('ver'), 2600);
}

let audio;
function pitido(ok = true) {
  try {
    audio ||= new (window.AudioContext || window.webkitAudioContext)();
    const o = audio.createOscillator(), g = audio.createGain();
    o.frequency.value = ok ? 1250 : 330;
    g.gain.setValueAtTime(0.18, audio.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + (ok ? 0.12 : 0.3));
    o.connect(g).connect(audio.destination);
    o.start(); o.stop(audio.currentTime + 0.3);
  } catch { /* sin sonido */ }
  navigator.vibrate?.(ok ? 60 : [80, 60, 80]);
}

// ---------- Navegación ----------
const TITULOS = { vender: 'Vender', productos: 'Productos', resumen: 'Resumen', mas: 'Más' };
function irA(vista) {
  document.querySelectorAll('.vista').forEach((v) => v.classList.toggle('activa', v.id === 'vista-' + vista));
  document.querySelectorAll('.nav button').forEach((b) => b.toggleAttribute('aria-current', b.dataset.vista === vista));
  document.querySelectorAll('.nav button[aria-current]').forEach((b) => b.setAttribute('aria-current', 'page'));
  $('#titulo').textContent = TITULOS[vista];
  if (vista === 'productos') pintarProductos();
  if (vista === 'resumen') pintarResumen();
  if (vista === 'mas') pintarInfo();
}

// ---------- Escáner ----------
const FORMATOS = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'qr_code'];
let detector, stream, bucle, modoEscaner, ultimo = { codigo: '', t: 0 };

function crearDetector() {
  if (detector) return detector;
  const api = window.BarcodeDetectionAPI;
  // El .wasm se sirve desde la propia app para que funcione sin internet.
  api.prepareZXingModule({
    overrides: { locateFile: (path, prefix) => (path.endsWith('.wasm') ? new URL('vendor/' + path, location.href).href : prefix + path) },
  });
  detector = new api.BarcodeDetector({ formats: FORMATOS });
  return detector;
}

async function abrirEscaner(modo) {
  modoEscaner = modo;
  $('#escaneados').innerHTML = '';
  $('#escaner-msg').textContent = 'Apunta al código de barras';
  $('#escaner').showModal();
  try {
    crearDetector();
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false,
    });
    const v = $('#video');
    v.srcObject = stream;
    await v.play();
    leer();
  } catch (e) {
    console.warn(e);
    $('#escaner-msg').textContent = location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1'
      ? 'No se pudo abrir la cámara. Revisa el permiso o escribe el código abajo.'
      : 'La cámara necesita abrir la app con https. Escribe el código abajo.';
  }
}

function leer() {
  const v = $('#video');
  bucle = setTimeout(async () => {
    if (!stream) return;
    try {
      if (v.readyState >= 2) {
        const r = await detector.detect(v);
        if (r.length) await alLeer(r[0].rawValue.trim());
      }
    } catch (e) { console.warn(e); }
    leer();
  }, 160);
}

function cerrarEscaner() {
  clearTimeout(bucle);
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
  $('#escaner').close();
}

async function alLeer(codigo) {
  if (!codigo) return;
  const ahora = Date.now();
  if (codigo === ultimo.codigo && ahora - ultimo.t < 1800) return; // evita contar dos veces el mismo
  ultimo = { codigo, t: ahora };
  const mira = $('.mira');
  mira.classList.add('ok'); setTimeout(() => mira.classList.remove('ok'), 400);

  const prod = await obtener('productos', codigo);
  if (modoEscaner === 'venta') {
    if (!prod) {
      pitido(false);
      cerrarEscaner();
      avisar('Ese producto no está registrado. Regístralo ahora.');
      abrirFormulario({ codigo }, { luegoAlCarrito: true });
      return;
    }
    pitido();
    agregarAlCarrito(prod);
    const li = document.createElement('li');
    li.innerHTML = `<span>${esc(prod.nombre)}</span><b>${soles(prod.precio)}</b>`;
    $('#escaneados').prepend(li);
    $('#escaner-msg').textContent = `${carrito.reduce((s, i) => s + i.cant, 0)} productos · ${soles(totalCarrito())}`;
  } else {
    pitido(!!prod);
    cerrarEscaner();
    prod ? abrirDetalle(prod) : abrirFormulario({ codigo });
  }
}

// ---------- Carrito / venta ----------
let carrito = [];
const totalCarrito = () => redondear(carrito.reduce((s, i) => s + i.precio * i.cant, 0));

function agregarAlCarrito(p) {
  const it = carrito.find((i) => i.codigo === p.codigo);
  if (it) it.cant++;
  else carrito.unshift({ codigo: p.codigo, nombre: p.nombre, precio: p.precio, costo: p.costo || 0, cant: 1, stock: p.stock });
  pintarCarrito();
}

function pintarCarrito() {
  const ul = $('#carrito');
  ul.innerHTML = carrito.map((i, n) => `
    <li>
      <div class="nombre"><b>${esc(i.nombre)}</b><small>${soles(i.precio)} c/u${i.stock - i.cant < 0 ? ' · ⚠ no alcanza el stock' : ''}</small></div>
      <div class="cant">
        <button data-cant="-1" data-i="${n}" aria-label="Quitar uno de ${esc(i.nombre)}">−</button>
        <span>${i.cant}</span>
        <button data-cant="1" data-i="${n}" aria-label="Agregar uno de ${esc(i.nombre)}">+</button>
      </div>
      <span class="monto">${soles(i.precio * i.cant)}</span>
    </li>`).join('');
  $('#carrito-vacio').hidden = carrito.length > 0;
  $('#pie-venta').hidden = carrito.length === 0;
  $('#total-venta').textContent = soles(totalCarrito());
}

async function cobrar() {
  if (!carrito.length) return;
  const items = carrito.map(({ codigo, nombre, precio, costo, cant }) => ({ codigo, nombre, precio, costo, cant }));
  const total = await registrarVenta(items);
  carrito = [];
  pintarCarrito();
  pitido();
  avisar(`Venta guardada: ${soles(total)}`);
}

// ---------- Productos ----------
let filtro = 'todos';

async function pintarProductos() {
  const q = sinTildes($('#buscar-producto').value.trim());
  let ps = await obtenerTodos('productos');
  $('#productos-vacio').hidden = ps.length > 0;
  if (q) ps = ps.filter((p) => sinTildes(`${p.nombre} ${p.categoria || ''} ${p.codigo}`).includes(q));
  if (filtro === 'bajo') ps = ps.filter((p) => nivel(p) === 'bajo');
  if (filtro === 'cero') ps = ps.filter((p) => nivel(p) === 'cero');
  ps.sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
  $('#lista-productos').innerHTML = ps.map((p) => `
    <li class="producto" data-codigo="${esc(p.codigo)}" tabindex="0" role="button">
      <div class="nombre"><b>${esc(p.nombre)}</b><small>${soles(p.precio)}${p.categoria ? ' · ' + esc(p.categoria) : ''}</small></div>
      <span class="stock ${nivel(p)}" aria-label="Quedan ${p.stock}">${p.stock}</span>
    </li>`).join('');
}

let fichaActual = null, fichaOpciones = {};

async function abrirFormulario(prod, opciones = {}) {
  fichaActual = prod;
  fichaOpciones = opciones;
  const f = $('#form-producto');
  const existe = !!prod.nombre;
  $('#ficha-titulo').textContent = existe ? 'Editar producto' : 'Producto nuevo';
  $('#ficha-codigo').textContent = prod.codigo.startsWith('BOD-') ? 'Sin código de barras' : 'Código: ' + prod.codigo;
  f.nombre.value = prod.nombre || '';
  f.precio.value = prod.precio ?? '';
  f.costo.value = prod.costo || '';
  f.stock.value = prod.stock ?? 0;
  f.minimo.value = prod.minimo ?? 3;
  f.categoria.value = prod.categoria || '';
  f.querySelector('[data-accion=borrar-producto]').hidden = !existe;
  const cats = [...new Set((await obtenerTodos('productos')).map((p) => p.categoria).filter(Boolean))];
  $('#categorias').innerHTML = ['Abarrotes', 'Bebidas', 'Lácteos', 'Golosinas', 'Limpieza', 'Aseo personal', 'Panadería', ...cats]
    .filter((c, i, a) => a.indexOf(c) === i).map((c) => `<option value="${esc(c)}">`).join('');
  $('#ficha').showModal();
  if (!existe && !prod.codigo.startsWith('BOD-')) sugerirNombre(prod.codigo);
  else f.nombre.focus();
}

// Busca el nombre en Open Food Facts (base abierta). Si no hay internet o no está, se escribe a mano.
async function sugerirNombre(codigo) {
  const f = $('#form-producto');
  if (!navigator.onLine || !/^\d{8,14}$/.test(codigo)) return f.nombre.focus();
  f.nombre.placeholder = 'Buscando nombre…';
  try {
    const ctl = new AbortController();
    setTimeout(() => ctl.abort(), 4000);
    const r = await fetch(`https://world.openfoodfacts.org/api/v2/product/${codigo}.json?fields=product_name_es,product_name,brands,categories_tags`, { signal: ctl.signal });
    const j = await r.json();
    const p = j.product;
    if (j.status === 1 && p && !f.nombre.value) {
      const base = (p.product_name_es || p.product_name || '').trim();
      const marca = (p.brands || '').split(',')[0].trim();
      const yaTieneMarca = marca && sinTildes(base).includes(sinTildes(marca.split(' ')[0]));
      const nombre = yaTieneMarca || !marca ? base : [base, marca].filter(Boolean).join(' — ');
      if (nombre) { f.nombre.value = nombre.slice(0, 80); avisar('Nombre sugerido. Corrígelo si hace falta.'); }
    }
  } catch { /* sin conexión o no encontrado */ }
  f.nombre.placeholder = '';
  f.precio.focus();
}

async function guardarFormulario(e) {
  e.preventDefault();
  const f = e.target;
  if (!f.reportValidity()) return;
  const antes = await obtener('productos', fichaActual.codigo);
  const prod = {
    ...(antes || {}),
    codigo: fichaActual.codigo,
    nombre: f.nombre.value.trim(),
    precio: redondear(num(f.precio.value)),
    costo: redondear(num(f.costo.value)),
    stock: ent(f.stock.value),
    minimo: ent(f.minimo.value),
    categoria: f.categoria.value.trim(),
    creado: antes?.creado || new Date().toISOString(),
  };
  const dif = prod.stock - (antes?.stock || 0);
  const mov = dif ? { tipo: antes ? 'ajuste' : 'entrada', cantidad: dif, precio: prod.precio, costo: prod.costo } : null;
  await guardarProducto(prod, mov);
  $('#ficha').close();
  avisar(antes ? 'Cambios guardados' : 'Producto registrado');
  if (fichaOpciones.luegoAlCarrito) { irA('vender'); agregarAlCarrito(prod); }
  pintarProductos();
}

async function borrarProducto() {
  if (!fichaActual || !confirm(`¿Borrar «${fichaActual.nombre}»? Las ventas pasadas se conservan.`)) return;
  await tx(['productos'], 'readwrite', (t) => t.objectStore('productos').delete(fichaActual.codigo));
  $('#ficha').close();
  avisar('Producto borrado');
  pintarProductos();
}

let detalleActual = null;
function abrirDetalle(p) {
  detalleActual = p;
  $('#detalle-nombre').textContent = p.nombre;
  $('#detalle-info').textContent = `${soles(p.precio)}${p.costo ? ' · costó ' + soles(p.costo) : ''}${p.categoria ? ' · ' + p.categoria : ''}`;
  $('#detalle-stock').textContent = p.stock;
  $('#detalle-cant').value = 1;
  $('#detalle').showModal();
}

async function registrarEntrada() {
  const n = ent($('#detalle-cant').value);
  if (n <= 0) return avisar('Pon cuántos llegaron');
  const p = await obtener('productos', detalleActual.codigo);
  p.stock = (p.stock || 0) + n;
  await guardarProducto(p, { tipo: 'entrada', cantidad: n, precio: p.precio, costo: p.costo });
  $('#detalle').close();
  pitido();
  avisar(`+${n} ${p.nombre}. Ahora hay ${p.stock}.`);
  pintarProductos();
}

// ---------- Resumen ----------
async function pintarResumen() {
  const [ps, ventas, movs] = await Promise.all([obtenerTodos('productos'), obtenerTodos('ventas'), obtenerTodos('movimientos')]);
  const hoy = diaLocal(new Date());
  const dias = [...Array(7)].map((_, i) => { const d = new Date(); d.setDate(d.getDate() - 6 + i); return diaLocal(d); });
  const porDia = Object.fromEntries(dias.map((d) => [d, 0]));
  let ganHoy = 0, nHoy = 0;
  const top = {};
  for (const v of ventas) {
    const d = diaLocal(v.fecha);
    if (d in porDia) {
      porDia[d] += v.total;
      for (const it of v.items) top[it.nombre] = (top[it.nombre] || 0) + it.cant;
    }
    if (d === hoy) { nHoy++; for (const it of v.items) ganHoy += (it.precio - (it.costo || 0)) * it.cant; }
  }
  $('#r-hoy').textContent = soles(porDia[hoy]);
  $('#r-hoy-n').textContent = `${nHoy} venta${nHoy === 1 ? '' : 's'}`;
  $('#r-ganancia').textContent = soles(ganHoy);
  $('#r-semana').textContent = soles(Object.values(porDia).reduce((a, b) => a + b, 0));
  const valor = ps.reduce((s, p) => s + Math.max(p.stock, 0) * (p.costo || p.precio), 0);
  $('#r-valor').textContent = soles(valor);
  $('#r-valor-n').textContent = `${ps.length} productos`;

  const max = Math.max(...Object.values(porDia), 1);
  const nombreDia = (d) => new Date(d + 'T12:00').toLocaleDateString('es-PE', { weekday: 'short' }).replace('.', '');
  $('#grafico').innerHTML = dias.map((d) => `
    <div class="col ${d === hoy ? 'hoy' : ''}">
      <span class="valor">${porDia[d] ? Math.round(porDia[d]) : ''}</span>
      <div class="barra-g" style="height:${(porDia[d] / max) * 80}%"></div>
      <span>${nombreDia(d)}</span>
    </div>`).join('');
  $('#grafico').setAttribute('aria-label', 'Ventas por día: ' + dias.map((d) => `${nombreDia(d)} ${soles(porDia[d])}`).join(', '));

  const bajos = ps.filter((p) => nivel(p)).sort((a, b) => a.stock - b.stock);
  $('#r-bajos').innerHTML = bajos.length
    ? bajos.map((p) => `<li><span class="nombre">${esc(p.nombre)}</span><span class="stock ${nivel(p)}">${p.stock}</span></li>`).join('')
    : '<li>Todo con stock suficiente 👍</li>';

  const topL = Object.entries(top).sort((a, b) => b[1] - a[1]).slice(0, 5);
  $('#r-top').innerHTML = topL.length
    ? topL.map(([n, c], i) => `<li><span class="nombre">${i + 1}. ${esc(n)}</span><b>${c}</b></li>`).join('')
    : '<li>Aún no hay ventas esta semana</li>';

  const TIPO = { venta: 'Vendido', entrada: 'Llegó', ajuste: 'Ajuste' };
  const ult = movs.sort((a, b) => b.id - a.id).slice(0, 12);
  $('#r-movs').innerHTML = ult.length
    ? ult.map((m) => `<li><span class="nombre">${esc(m.nombre)}<br><small>${TIPO[m.tipo] || m.tipo} · ${new Date(m.fecha).toLocaleString('es-PE', { dateStyle: 'short', timeStyle: 'short' })}</small></span><b>${m.cantidad > 0 ? '+' : ''}${m.cantidad}</b></li>`).join('')
    : '<li>Sin movimientos todavía</li>';
}

// ---------- Respaldo y exportación ----------
function descargar(nombre, contenido, tipo) {
  const url = URL.createObjectURL(new Blob([contenido], { type: tipo }));
  const a = Object.assign(document.createElement('a'), { href: url, download: nombre });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
const csv = (filas) => '﻿' + filas.map((f) => f.map((c) => {
  let s = String(c ?? '');
  if (/^[=+\-@]/.test(s) && isNaN(Number(s))) s = "'" + s; // evita fórmulas al abrir en Excel
  return /[,;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}).join(',')).join('\r\n');

async function respaldo() {
  const datos = { app: 'mi-bodega', version: 1, fecha: new Date().toISOString(),
    productos: await obtenerTodos('productos'), ventas: await obtenerTodos('ventas'), movimientos: await obtenerTodos('movimientos') };
  descargar(`bodega-copia-${diaLocal(new Date())}.json`, JSON.stringify(datos), 'application/json');
  localStorage.setItem('ultimoRespaldo', datos.fecha);
  pintarInfo();
}

async function exportarProductos() {
  const ps = await obtenerTodos('productos');
  const filas = [['Código', 'Nombre', 'Categoría', 'Precio', 'Costo', 'Stock', 'Mínimo']]
    .concat(ps.map((p) => [p.codigo, p.nombre, p.categoria, p.precio.toFixed(2), (p.costo || 0).toFixed(2), p.stock, p.minimo]));
  descargar(`productos-${diaLocal(new Date())}.csv`, csv(filas), 'text/csv');
}

async function exportarVentas() {
  const vs = await obtenerTodos('ventas');
  const filas = [['Venta', 'Fecha', 'Hora', 'Producto', 'Cantidad', 'Precio', 'Subtotal']];
  for (const v of vs) for (const it of v.items) {
    const d = new Date(v.fecha);
    filas.push([v.id, diaLocal(d), d.toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit' }), it.nombre, it.cant, it.precio.toFixed(2), (it.precio * it.cant).toFixed(2)]);
  }
  descargar(`ventas-${diaLocal(new Date())}.csv`, csv(filas), 'text/csv');
}

async function restaurar(archivo) {
  try {
    const d = JSON.parse(await archivo.text());
    if (d.app !== 'mi-bodega' || !Array.isArray(d.productos)) throw new Error('formato');
    if (!confirm(`Esta copia tiene ${d.productos.length} productos y ${d.ventas?.length || 0} ventas (${new Date(d.fecha).toLocaleString('es-PE')}). Reemplazará lo que hay ahora en el celular. ¿Seguir?`)) return;
    await tx(['productos', 'ventas', 'movimientos'], 'readwrite', (t) => {
      for (const s of ['productos', 'ventas', 'movimientos']) {
        const st = t.objectStore(s);
        st.clear();
        for (const x of d[s] || []) st.put(x);
      }
    });
    avisar('Copia recuperada');
    irA('productos');
  } catch {
    avisar('Ese archivo no es una copia de Mi Bodega');
  }
}

async function pintarInfo() {
  const u = localStorage.getItem('ultimoRespaldo');
  const persist = await navigator.storage?.persisted?.();
  $('#info-almacen').textContent = (u ? `Última copia: ${new Date(u).toLocaleString('es-PE')}. ` : 'Aún no has descargado una copia. ')
    + (persist ? 'El celular no borrará estos datos por falta de espacio.' : '');
}

// ---------- Búsqueda en venta ----------
async function sugerirVenta() {
  const q = sinTildes($('#buscar-venta').value.trim());
  const ul = $('#sugerencias-venta');
  if (q.length < 2) { ul.innerHTML = ''; return; }
  const ps = (await obtenerTodos('productos')).filter((p) => sinTildes(p.nombre).includes(q)).slice(0, 6);
  ul.innerHTML = ps.length
    ? ps.map((p) => `<li><button data-agregar="${esc(p.codigo)}"><span>${esc(p.nombre)}</span><b>${soles(p.precio)}</b></button></li>`).join('')
    : '<li class="pequeno" style="padding:8px">No encontrado. Regístralo en «Productos».</li>';
}

// ---------- Eventos ----------
function eventos() {
  document.querySelector('.nav').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) irA(b.dataset.vista); });

  document.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-accion]');
    if (!b) return;
    const acciones = {
      'escanear-venta': () => abrirEscaner('venta'),
      'escanear-producto': () => abrirEscaner('producto'),
      'cerrar-escaner': cerrarEscaner,
      'nuevo-sin-codigo': () => abrirFormulario({ codigo: 'BOD-' + Date.now().toString(36).toUpperCase() }),
      'cerrar-ficha': () => $('#ficha').close(),
      'borrar-producto': borrarProducto,
      'cerrar-detalle': () => $('#detalle').close(),
      'entrada': registrarEntrada,
      'editar': () => { $('#detalle').close(); abrirFormulario(detalleActual); },
      'cobrar': cobrar,
      'vaciar-carrito': () => { if (confirm('¿Cancelar esta venta?')) { carrito = []; pintarCarrito(); } },
      'respaldo': respaldo,
      'instalar': instalar,
      'no-instalar': () => { localStorage.setItem('noInstalar', '1'); $('#instalar').hidden = true; },
      'exportar-productos': exportarProductos,
      'exportar-ventas': exportarVentas,
    };
    acciones[b.dataset.accion]?.();
  });

  $('#carrito').addEventListener('click', (e) => {
    const b = e.target.closest('[data-cant]');
    if (!b) return;
    const it = carrito[+b.dataset.i];
    it.cant += +b.dataset.cant;
    if (it.cant <= 0) carrito.splice(+b.dataset.i, 1);
    pintarCarrito();
  });

  $('#buscar-venta').addEventListener('input', sugerirVenta);
  $('#sugerencias-venta').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-agregar]');
    if (!b) return;
    agregarAlCarrito(await obtener('productos', b.dataset.agregar));
    $('#buscar-venta').value = '';
    $('#sugerencias-venta').innerHTML = '';
  });

  $('#buscar-producto').addEventListener('input', pintarProductos);
  document.querySelector('.filtros').addEventListener('click', (e) => {
    const b = e.target.closest('[data-filtro]');
    if (!b) return;
    filtro = b.dataset.filtro;
    document.querySelectorAll('.filtros button').forEach((x) => x.setAttribute('aria-checked', x === b));
    pintarProductos();
  });
  const abrirDesdeLista = async (e) => {
    const li = e.target.closest('[data-codigo]');
    if (li) abrirDetalle(await obtener('productos', li.dataset.codigo));
  };
  $('#lista-productos').addEventListener('click', abrirDesdeLista);
  $('#lista-productos').addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); abrirDesdeLista(e); } });

  $('#form-producto').addEventListener('submit', guardarFormulario);
  $('#form-manual').addEventListener('submit', (e) => {
    e.preventDefault();
    const c = $('#codigo-manual').value.trim();
    $('#codigo-manual').value = '';
    ultimo = { codigo: '', t: 0 };
    alLeer(c);
  });
  $('#escaner').addEventListener('cancel', (e) => { e.preventDefault(); cerrarEscaner(); });
  document.querySelectorAll('[data-paso]').forEach((b) => b.addEventListener('click', () => {
    const i = $('#detalle-cant');
    i.value = Math.max(1, ent(i.value) + +b.dataset.paso);
  }));
  $('#archivo-restaurar').addEventListener('change', (e) => { const f = e.target.files[0]; if (f) restaurar(f); e.target.value = ''; });

  const red = () => { $('#estado-red').hidden = navigator.onLine; };
  addEventListener('online', red); addEventListener('offline', red); red();
}

// ---------- Instalar en la pantalla de inicio ----------
let avisoInstalar = null;
function prepararInstalacion() {
  const instalada = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  if (instalada || localStorage.getItem('noInstalar')) return;
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
  if (ios) {
    $('#instalar-texto').textContent = 'Toca el botón Compartir (el cuadrito con la flecha ⬆) y luego «Agregar a inicio».';
    $('#boton-instalar').hidden = true;
    $('#instalar').hidden = false;
  }
  // Android/Chrome: el navegador avisa cuando se puede instalar con un toque.
  addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    avisoInstalar = e;
    $('#boton-instalar').hidden = false;
    $('#instalar').hidden = false;
  });
  addEventListener('appinstalled', () => { $('#instalar').hidden = true; avisar('¡Listo! Ya está en tu pantalla de inicio.'); });
}
async function instalar() {
  if (!avisoInstalar) return;
  avisoInstalar.prompt();
  await avisoInstalar.userChoice;
  avisoInstalar = null;
  $('#instalar').hidden = true;
}

// ---------- Inicio ----------
(async function iniciar() {
  db = await abrirDB();
  eventos();
  prepararInstalacion();
  pintarCarrito();
  navigator.storage?.persist?.();
  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
  window.__bodega = { obtenerTodos, guardarProducto, registrarVenta, alLeer }; // para pruebas
})();
