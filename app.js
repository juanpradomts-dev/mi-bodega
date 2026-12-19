/* Mi Bodega — inventario, ventas, fiado y caja escaneando con el celular.
   Datos: IndexedDB en el propio teléfono. Lector: barcode-detector (ZXing-C++ WASM, MIT).
   QR de etiquetas: qrcode-generator (MIT). */
'use strict';
const VERSION_APP = '19-dic-2026 · precio automático';

// ---------- Base de datos ----------
const DB_NOMBRE = 'mi-bodega';
const STORES = ['productos', 'movimientos', 'ventas', 'clientes', 'abonos', 'gastos'];
let db;

function abrirDB() {
  return new Promise((ok, mal) => {
    const req = indexedDB.open(DB_NOMBRE, 3);
    req.onupgradeneeded = (e) => {
      const d = req.result;
      if (e.oldVersion < 1) {
        d.createObjectStore('productos', { keyPath: 'codigo' }).createIndex('nombre', 'nombre');
        d.createObjectStore('movimientos', { keyPath: 'id', autoIncrement: true }).createIndex('fecha', 'fecha');
        d.createObjectStore('ventas', { keyPath: 'id', autoIncrement: true }).createIndex('fecha', 'fecha');
      }
      if (e.oldVersion < 2) {
        d.createObjectStore('clientes', { keyPath: 'id', autoIncrement: true });
        d.createObjectStore('abonos', { keyPath: 'id', autoIncrement: true }).createIndex('clienteId', 'clienteId');
        d.createObjectStore('gastos', { keyPath: 'id', autoIncrement: true }).createIndex('fecha', 'fecha');
      }
      // Solo agrega un índice: no cambia ningún dato. Sirve para hallar al instante el último precio de un código.
      if (e.oldVersion < 3) req.transaction.objectStore('movimientos').createIndex('codigo', 'codigo');
    };
    req.onsuccess = () => { req.result.onversionchange = () => req.result.close(); ok(req.result); };
    req.onerror = () => mal(req.error);
  });
}

// Ejecuta fn dentro de una transacción y espera a que termine. fn puede devolver un valor (o un objeto {v}) que se resuelve al final.
function tx(stores, modo, fn) {
  return new Promise((ok, mal) => {
    const t = db.transaction(stores, modo);
    const caja = {};
    t.oncomplete = () => ok(caja.v);
    t.onerror = () => mal(t.error);
    t.onabort = () => mal(t.error);
    fn(t, caja);
  });
}
const pedir = (r) => new Promise((ok, mal) => { r.onsuccess = () => ok(r.result); r.onerror = () => mal(r.error); });
const obtenerTodos = (store) => pedir(db.transaction([store], 'readonly').objectStore(store).getAll());
const obtener = (store, k) => pedir(db.transaction([store], 'readonly').objectStore(store).get(k));
const movimientosDe = (codigo) => pedir(db.transaction(['movimientos'], 'readonly').objectStore('movimientos').index('codigo').getAll(codigo));
const poner = (store, obj) => tx([store], 'readwrite', (t, c) => { t.objectStore(store).put(obj).onsuccess = (e) => { c.v = e.target.result; }; });
const borrar = (store, k) => tx([store], 'readwrite', (t) => t.objectStore(store).delete(k));

// Guarda un producto y, si cambia el stock, deja el movimiento.
async function guardarProducto(prod, mov) {
  prod.actualizado = new Date().toISOString();
  await tx(['productos', 'movimientos'], 'readwrite', (t) => {
    t.objectStore('productos').put(prod);
    if (mov) t.objectStore('movimientos').add({ fecha: prod.actualizado, codigo: prod.codigo, nombre: prod.nombre, ...(prod.costoEstimado ? { costoEstimado: true } : {}), ...mov });
  });
}

// Registra la venta, baja el stock y deja los movimientos, todo en una sola transacción.
async function registrarVenta(items, pago) {
  const fecha = new Date().toISOString();
  const total = redondear(items.reduce((s, i) => s + i.precio * i.cant, 0));
  const venta = { fecha, items, total, ...pago };
  const id = await tx(['productos', 'movimientos', 'ventas'], 'readwrite', (t, c) => {
    const ps = t.objectStore('productos');
    const vreq = t.objectStore('ventas').add(venta);
    vreq.onsuccess = () => {
      c.v = vreq.result;
      for (const it of items) {
        t.objectStore('movimientos').add({ fecha, codigo: it.codigo, nombre: it.nombre, tipo: 'venta', cantidad: -it.cant, precio: it.precio, costo: it.costo, ...(it.costoEstimado ? { costoEstimado: true } : {}), ventaId: c.v });
        ps.get(it.codigo).onsuccess = (e) => {
          const p = e.target.result;
          if (p) { p.stock = redondear3((p.stock || 0) - it.cant); p.actualizado = fecha; ps.put(p); }
        };
      }
    };
  });
  return { id, total };
}

async function anularVenta(id) {
  const fecha = new Date().toISOString();
  await tx(['productos', 'movimientos', 'ventas'], 'readwrite', (t) => {
    const vs = t.objectStore('ventas');
    vs.get(id).onsuccess = (e) => {
      const v = e.target.result;
      if (!v || v.anulada) return;
      v.anulada = fecha;
      vs.put(v);
      const ps = t.objectStore('productos');
      for (const it of v.items) {
        t.objectStore('movimientos').add({ fecha, codigo: it.codigo, nombre: it.nombre, tipo: 'anulación', cantidad: it.cant, ventaId: id });
        ps.get(it.codigo).onsuccess = (ev) => {
          const p = ev.target.result;
          if (p) { p.stock = redondear3((p.stock || 0) + it.cant); p.actualizado = fecha; ps.put(p); }
        };
      }
    };
  });
}

// ---------- Utilidades ----------
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const soles = (n) => { const v = Math.round((Number(n) || 0) * 100) / 100; return (v < 0 ? '− S/ ' : 'S/ ') + Math.abs(v).toFixed(2); };
const redondear = (n) => Math.round(n * 100) / 100;
const redondear3 = (n) => Math.round(n * 1000) / 1000;
const num = (s) => { const v = parseFloat(String(s ?? '').replace(',', '.')); return Number.isFinite(v) ? v : 0; };
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const diaLocal = (d) => new Date(d).toLocaleDateString('en-CA'); // AAAA-MM-DD en la hora del celular
const hoyLocal = () => diaLocal(new Date());
const sinTildes = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const nivel = (p) => (p.stock <= 0 ? 'cero' : p.stock <= (p.minimo ?? 3) ? 'bajo' : '');
const cantTxt = (c, u) => (u === 'kg' ? `${redondear3(c)} kg` : String(redondear3(c)));
const hora = (f) => new Date(f).toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit' });
const fechaCorta = (f) => new Date(f).toLocaleDateString('es-PE', { day: 'numeric', month: 'short' });
const PAGO = { efectivo: 'Efectivo', yape: 'Yape', plin: 'Plin', fiado: 'Fiado' };
const ajustes = () => JSON.parse(localStorage.getItem('ajustes') || '{}');
const guardarAjuste = (k, v) => localStorage.setItem('ajustes', JSON.stringify({ ...ajustes(), [k]: v }));
const nombreBodega = () => ajustes().nombre || 'la bodega';

function diasParaVencer(p) {
  if (!p.vence) return null;
  const hoy = new Date(hoyLocal() + 'T00:00');
  return Math.round((new Date(p.vence + 'T00:00') - hoy) / 86400000);
}

let avisoTimer;
function avisar(txt) {
  const a = $('#aviso');
  a.textContent = txt;
  a.classList.add('ver');
  clearTimeout(avisoTimer);
  avisoTimer = setTimeout(() => a.classList.remove('ver'), 2800);
}

let audio;
function pitido(ok = true) {
  if (ajustes().sonido !== false) {
    try {
      audio ||= new (window.AudioContext || window.webkitAudioContext)();
      const o = audio.createOscillator(), g = audio.createGain();
      o.frequency.value = ok ? 1250 : 330;
      g.gain.setValueAtTime(0.18, audio.currentTime);
      g.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + (ok ? 0.12 : 0.3));
      o.connect(g).connect(audio.destination);
      o.start(); o.stop(audio.currentTime + 0.3);
    } catch { /* sin sonido */ }
  }
  navigator.vibrate?.(ok ? 60 : [80, 60, 80]);
}

function abrirWhatsApp(texto, telefono = '') {
  const tel = String(telefono).replace(/\D/g, '');
  const destino = tel ? (tel.length === 9 ? '51' + tel : tel) : '';
  window.open(`https://wa.me/${destino}?text=${encodeURIComponent(texto)}`, '_blank', 'noopener');
}

// ---------- Navegación ----------
const TITULOS = { vender: 'Vender', productos: 'Productos', fiado: 'Fiado', resumen: 'Resumen', mas: 'Más' };
let vistaActual = 'vender';
function irA(vista) {
  vistaActual = vista;
  $$('.vista').forEach((v) => v.classList.toggle('activa', v.id === 'vista-' + vista));
  $$('.nav button').forEach((b) => (b.dataset.vista === vista ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current')));
  $('#titulo').textContent = TITULOS[vista];
  scrollTo(0, 0);
  refrescar();
}
function refrescar() {
  ({ productos: pintarProductos, fiado: pintarClientes, resumen: pintarResumen, mas: pintarInfo }[vistaActual])?.();
}

// ---------- Escáner ----------
// Velocidad: usa el lector nativo del celular si existe (Android/Chrome: muy rápido); si no, ZXing en un worker.
// Precisión: lee solo el recuadro de la mira, valida el dígito de control de EAN/UPC y pide dos lecturas iguales seguidas en códigos de barras.
const FORMATOS = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'qr_code'];
let stream, corriendo = false, modoEscaner, linternaOn = false, zoomActual = 1;
let lector = null;              // { tipo: 'nativo' | 'worker' | 'principal', detectar(canvas) }
let lienzo, ctxLienzo;
let ultimoVisto = { codigo: '', t: 0 }, aceptado = { codigo: '', t: 0 }, candidato = { codigo: '', n: 0, t: 0 };
let recepcion = {};             // modo mercadería: { codigo: cantidad escaneada en esta tanda }
const tiempos = [];             // ms por lectura (para el diagnóstico)

function digitoControlOk(c) {
  if (!/^\d+$/.test(c) || ![8, 12, 13].includes(c.length)) return true; // solo validamos EAN-8, UPC-A y EAN-13
  const d = c.padStart(13, '0').split('').map(Number);
  const suma = d.slice(0, 12).reduce((s, x, i) => s + x * (i % 2 ? 3 : 1), 0);
  return (10 - (suma % 10)) % 10 === d[12];
}

async function prepararLector() {
  if (lector) return lector;
  // 1) Lector nativo con EAN-13
  try {
    if ('BarcodeDetector' in window && !window.BarcodeDetector.__ponyfill) {
      const soportados = await window.BarcodeDetector.getSupportedFormats();
      if (soportados.includes('ean_13')) {
        const nativo = new window.BarcodeDetector({ formats: FORMATOS.filter((f) => soportados.includes(f)) });
        lector = { tipo: 'nativo', detectar: async (canvas) => (await nativo.detect(canvas)).map((x) => ({ valor: x.rawValue, formato: x.format })) };
        return lector;
      }
    }
  } catch { /* sigue con ZXing */ }
  // 2) ZXing en un worker (no traba la pantalla)
  try {
    const w = new Worker('lector-worker.js');
    let sec = 0;
    const pendientes = new Map();
    w.onmessage = (e) => { const p = pendientes.get(e.data.id); if (p) { pendientes.delete(e.data.id); e.data.error ? p.mal(e.data.error) : p.ok(e.data.codigos); } };
    const detectar = (canvas) => new Promise((ok, mal) => {
      const id = ++sec;
      const imagen = ctxLienzo.getImageData(0, 0, canvas.width, canvas.height);
      pendientes.set(id, { ok, mal });
      w.postMessage({ id, imagen, formatos: FORMATOS }, [imagen.data.buffer]);
    });
    // Prueba rápida: si el worker no arranca en 4 s, usamos el hilo principal.
    const prueba = document.createElement('canvas'); prueba.width = prueba.height = 8;
    lienzo ||= document.createElement('canvas'); ctxLienzo ||= lienzo.getContext('2d', { willReadFrequently: true });
    lienzo.width = lienzo.height = 8;
    await Promise.race([detectar(lienzo), new Promise((_, mal) => setTimeout(() => mal('lento'), 4000))]);
    lector = { tipo: 'worker', detectar };
    return lector;
  } catch { /* sigue en el hilo principal */ }
  // 3) ZXing en el hilo principal
  const api = window.BarcodeDetectionAPI;
  api.prepareZXingModule({
    overrides: { locateFile: (path, prefix) => (path.endsWith('.wasm') ? new URL('vendor/' + path, location.href).href : prefix + path) },
  });
  const det = new api.BarcodeDetector({ formats: FORMATOS });
  lector = { tipo: 'principal', detectar: async (canvas) => (await det.detect(canvas)).map((x) => ({ valor: x.rawValue, formato: x.format })) };
  return lector;
}

// Recorta del video exactamente lo que se ve dentro de la mira (el video se muestra con object-fit: cover).
function recortarMira() {
  const v = $('#video'), m = $('.mira');
  const rv = v.getBoundingClientRect(), rm = m.getBoundingClientRect();
  const escala = Math.max(rv.width / v.videoWidth, rv.height / v.videoHeight);
  const offX = (rv.width - v.videoWidth * escala) / 2, offY = (rv.height - v.videoHeight * escala) / 2;
  let sx = (rm.left - rv.left - offX) / escala, sy = (rm.top - rv.top - offY) / escala;
  let sw = rm.width / escala, sh = rm.height / escala;
  // margen extra del 15 % para no cortar códigos al borde
  sx -= sw * 0.15; sy -= sh * 0.15; sw *= 1.3; sh *= 1.3;
  sx = Math.max(0, sx); sy = Math.max(0, sy);
  sw = Math.min(v.videoWidth - sx, sw); sh = Math.min(v.videoHeight - sy, sh);
  // Sin achicar salvo que el recorte sea enorme: al reducir, las barras finas se mezclan y el código no se lee.
  // Si hay que reducir, se hace a la mitad exacta para no deformar las barras.
  const k = sw > 1400 ? 0.5 : 1;
  lienzo.width = Math.round(sw * k); lienzo.height = Math.round(sh * k);
  ctxLienzo.drawImage(v, sx, sy, sw, sh, 0, 0, lienzo.width, lienzo.height);
  return lienzo;
}

// Deja lista la conexión con las bases abiertas para que los datos lleguen antes al escanear algo nuevo.
function prepararConexion() {
  $$('link[data-bases]').forEach((l) => l.remove());
  if (!navigator.onLine) return;
  for (const [, host] of BASES) document.head.append(Object.assign(document.createElement('link'), { rel: 'preconnect', href: `https://${host}`, crossOrigin: 'anonymous' }));
  $$('link[rel=preconnect]').forEach((l) => { l.dataset.bases = ''; });
}

async function abrirEscaner(modo) {
  if (modo !== 'venta') prepararConexion();
  modoEscaner = modo;
  recepcion = {};
  candidato = { codigo: '', n: 0, t: 0 };
  $('#escaneados').innerHTML = '';
  $('#escaner-msg').textContent = { venta: 'Pasa los productos por el recuadro', mercaderia: 'Pasa cada producto que llegó', producto: 'Apunta al código de barras' }[modo];
  $('#escaner-titulo').textContent = { venta: 'Vender', mercaderia: 'Llegó mercadería', producto: 'Buscar o registrar' }[modo];
  $('#linterna').hidden = true;
  $('#zoom').hidden = true;
  $('#escaner').showModal();
  lienzo ||= document.createElement('canvas');
  ctxLienzo ||= lienzo.getContext('2d', { willReadFrequently: true });
  try {
    const [s] = await Promise.all([
      navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } }, audio: false,
      }),
      prepararLector(),
    ]);
    stream = s;
    const v = $('#video');
    v.srcObject = stream;
    await v.play();
    await ajustarCamara();
    corriendo = true;
    bucleLectura();
  } catch (e) {
    console.warn(e);
    $('#escaner-msg').textContent = location.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(location.hostname)
      ? 'No se pudo abrir la cámara. Revisa el permiso o escribe el código abajo.'
      : 'La cámara necesita abrir la app con https. Escribe el código abajo.';
  }
}

// Enfoque continuo y un poco de zoom: el código llena más el cuadro y se lee antes.
async function ajustarCamara() {
  const pista = stream?.getVideoTracks()[0];
  const cap = pista?.getCapabilities?.() || {};
  const avanzado = [];
  if (cap.focusMode?.includes('continuous')) avanzado.push({ focusMode: 'continuous' });
  if (cap.exposureMode?.includes('continuous')) avanzado.push({ exposureMode: 'continuous' });
  if (cap.zoom) {
    zoomActual = Math.min(cap.zoom.max, Math.max(cap.zoom.min, ajustes().zoom ?? 1.5));
    avanzado.push({ zoom: zoomActual });
    $('#zoom').hidden = false;
    $('#zoom').textContent = zoomActual > 1.2 ? '1×' : '2×';
  }
  if (avanzado.length) try { await pista.applyConstraints({ advanced: avanzado }); } catch { /* el celular no lo permite */ }
  if (cap.torch) $('#linterna').hidden = false;
}

async function cambiarZoom() {
  const pista = stream?.getVideoTracks()[0];
  const cap = pista?.getCapabilities?.() || {};
  if (!cap.zoom) return;
  zoomActual = zoomActual > 1.2 ? Math.max(cap.zoom.min, 1) : Math.min(cap.zoom.max, 2);
  guardarAjuste('zoom', zoomActual);
  try { await pista.applyConstraints({ advanced: [{ zoom: zoomActual }] }); } catch { /* nada */ }
  $('#zoom').textContent = zoomActual > 1.2 ? '1×' : '2×';
}

async function enfocar() {
  const pista = stream?.getVideoTracks()[0];
  const modos = pista?.getCapabilities?.().focusMode || [];
  if (!modos.includes('single-shot')) return;
  try {
    await pista.applyConstraints({ advanced: [{ focusMode: 'single-shot' }] });
    setTimeout(() => pista.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {}), 1200);
  } catch { /* nada */ }
}

async function alternarLinterna() {
  const pista = stream?.getVideoTracks()[0];
  if (!pista) return;
  linternaOn = !linternaOn;
  try { await pista.applyConstraints({ advanced: [{ torch: linternaOn }] }); } catch { linternaOn = false; }
  $('#linterna').setAttribute('aria-label', linternaOn ? 'Apagar linterna' : 'Prender linterna');
  $('#linterna').classList.toggle('on', linternaOn);
}

// Lee cuadro tras cuadro, sin esperas fijas: en cuanto termina una lectura, empieza la siguiente.
function bucleLectura() {
  const v = $('#video');
  // Espera el próximo cuadro de la cámara; si el celular no avisa en 120 ms, lee igual.
  const siguiente = () => {
    if (!corriendo) return;
    let hecho = false;
    const ir = () => { if (!hecho) { hecho = true; paso(); } };
    if (v.requestVideoFrameCallback) v.requestVideoFrameCallback(ir); else requestAnimationFrame(ir);
    setTimeout(ir, 120);
  };
  const paso = async () => {
    if (!corriendo) return;
    if (v.readyState >= 2 && !$('#escaner').classList.contains('pausa')) {
      const t0 = performance.now();
      try {
        const r = await lector.detectar(recortarMira());
        tiempos.push(performance.now() - t0); if (tiempos.length > 50) tiempos.shift();
        await procesarLecturas(r);
      } catch (e) { console.warn(e); }
    }
    siguiente();
  };
  siguiente();
}

async function procesarLecturas(r) {
  const ahora = Date.now();
  const validos = r.filter((x) => x.valor && digitoControlOk(x.valor.trim()));
  if (!validos.length) {
    // El código salió del recuadro: la próxima vez que entre, cuenta como otra unidad.
    if (ultimoVisto.codigo && ahora - ultimoVisto.t > 450) { ultimoVisto = { codigo: '', t: 0 }; aceptado = { codigo: '', t: 0 }; }
    return;
  }
  const { valor, formato } = validos[0];
  const codigo = valor.trim();
  ultimoVisto = { codigo, t: ahora };
  // Códigos de barras: dos lecturas iguales seguidas (evita números mal leídos). QR ya trae corrección de errores.
  if (formato !== 'qr_code') {
    if (candidato.codigo === codigo && ahora - candidato.t < 700) candidato.n++;
    else candidato = { codigo, n: 1, t: ahora };
    candidato.t = ahora;
    if (candidato.n < 2) return;
  }
  // El mismo producto cuenta otra vez solo si salió del recuadro (o pasaron 2,5 s).
  if (codigo === aceptado.codigo && ahora - aceptado.t < 2500) { aceptado.t = ahora; return; }
  aceptado = { codigo, t: ahora };
  await alLeer(codigo, () => fotoChica($('#video')));
}

// Foto cuadrada y liviana (unos 10 KB) para la ficha. Sirve con el video de la cámara o con una imagen.
function fotoChica(origen, lado = 240) {
  const w = origen.videoWidth || origen.width, h = origen.videoHeight || origen.height;
  if (!w || !h) return '';
  const c = document.createElement('canvas');
  c.width = c.height = lado;
  const m = Math.min(w, h);
  c.getContext('2d').drawImage(origen, (w - m) / 2, (h - m) / 2, m, m, 0, 0, lado, lado);
  return c.toDataURL('image/jpeg', 0.7);
}

function cerrarEscaner() {
  corriendo = false;
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
  linternaOn = false;
  $('#linterna').classList.remove('on');
  $('#escaner').classList.remove('pausa');
  if ($('#escaner').open) $('#escaner').close();
  if (modoEscaner === 'mercaderia' && Object.keys(recepcion).length) {
    const n = Object.values(recepcion).reduce((a, b) => a + b, 0);
    avisar(`Mercadería guardada: ${redondear3(n)} unidades de ${Object.keys(recepcion).length} productos`);
  }
  refrescar();
}

// Pausa el escáner mientras se registra un producto nuevo y lo retoma al guardar.
function pausarEscaner(p) { $('#escaner').classList.toggle('pausa', p); }

function mostrarFlash(texto, ok = true) {
  const f = $('#flash');
  f.textContent = texto;
  f.className = 'flash ver' + (ok ? '' : ' mal');
  clearTimeout(mostrarFlash.t);
  mostrarFlash.t = setTimeout(() => (f.className = 'flash'), 1100);
}

async function alLeer(codigo, tomarFoto) {
  if (!codigo) return;
  const mira = $('.mira');
  mira.classList.add('ok'); setTimeout(() => mira.classList.remove('ok'), 350);
  const prod = await obtener('productos', codigo);

  if (!prod) {
    pitido(false);
    const foto = tomarFoto?.() || '';
    if (modoEscaner === 'producto') { cerrarEscaner(); abrirFormulario({ codigo }, { foto }); return; }
    // venta o mercadería: registrar sin salir del escáner
    pausarEscaner(true);
    mostrarFlash('Producto nuevo', false);
    abrirFormulario({ codigo }, { foto, desdeEscaner: true, luegoAlCarrito: modoEscaner === 'venta', stockInicial: modoEscaner === 'mercaderia' ? 1 : 0 });
    return;
  }

  pitido();
  if (modoEscaner === 'venta') {
    agregarAlCarrito(prod);
    mostrarFlash(`${prod.nombre} · ${soles(prod.precio)}`);
    pintarEscaneados();
    $('#escaner-msg').textContent = `${carrito.length} producto${carrito.length === 1 ? '' : 's'} · Total ${soles(totalCarrito())}`;
  } else if (modoEscaner === 'mercaderia') {
    const paso = prod.unidad === 'kg' ? 1 : 1;
    prod.stock = redondear3((prod.stock || 0) + paso);
    await guardarProducto(prod, { tipo: 'entrada', cantidad: paso, precio: prod.precio, costo: prod.costo });
    recepcion[codigo] = redondear3((recepcion[codigo] || 0) + paso);
    mostrarFlash(`+1 ${prod.nombre} (hay ${cantTxt(prod.stock, prod.unidad)})`);
    pintarEscaneados();
  } else {
    cerrarEscaner();
    abrirDetalle(prod);
  }
}

async function pintarEscaneados() {
  if (modoEscaner === 'venta') {
    $('#escaneados').innerHTML = carrito.map((i) => `<li><span>${esc(i.nombre)}</span><b>${cantTxt(i.cant, i.unidad)} · ${soles(i.precio * i.cant)}</b></li>`).join('');
  } else if (modoEscaner === 'mercaderia') {
    const ps = await Promise.all(Object.keys(recepcion).map((c) => obtener('productos', c)));
    $('#escaneados').innerHTML = ps.filter(Boolean).reverse().map((p) => `
      <li><span>${esc(p.nombre)}</span><b>+${cantTxt(recepcion[p.codigo], p.unidad)}</b>
      <button class="mini claro" data-deshacer="${esc(p.codigo)}" aria-label="Quitar uno de ${esc(p.nombre)}">−1</button></li>`).join('');
    const total = Object.values(recepcion).reduce((a, b) => a + b, 0);
    $('#escaner-msg').textContent = `${redondear3(total)} unidades de ${Object.keys(recepcion).length} productos`;
  }
}

async function deshacerRecepcion(codigo) {
  const p = await obtener('productos', codigo);
  if (!p || !recepcion[codigo]) return;
  p.stock = redondear3(p.stock - 1);
  await guardarProducto(p, { tipo: 'ajuste', cantidad: -1, precio: p.precio, costo: p.costo });
  recepcion[codigo] = redondear3(recepcion[codigo] - 1);
  if (recepcion[codigo] <= 0) delete recepcion[codigo];
  pintarEscaneados();
}

// ---------- Carrito ----------
let carrito = [];
const totalCarrito = () => redondear(carrito.reduce((s, i) => s + i.precio * i.cant, 0));

function agregarAlCarrito(p) {
  const it = carrito.find((i) => i.codigo === p.codigo);
  if (it) it.cant = redondear3(it.cant + (p.unidad === 'kg' ? 0.25 : 1));
  else carrito.unshift({ codigo: p.codigo, nombre: p.nombre, precio: p.precio, costo: p.costo || 0, costoEstimado: !!p.costoEstimado, cant: p.unidad === 'kg' ? 0.25 : 1, stock: p.stock, unidad: p.unidad || 'u' });
  pintarCarrito();
  if (p.unidad === 'kg' && !$('#escaner').open) {
    const i = carrito.findIndex((x) => x.codigo === p.codigo);
    setTimeout(() => { const inp = $(`#carrito input[data-i="${i}"]`); inp?.focus(); inp?.select(); }, 50);
  }
}

function pintarCarrito() {
  $('#carrito').innerHTML = carrito.map((i, n) => `
    <li>
      <div class="nombre"><b>${esc(i.nombre)}</b><small>${soles(i.precio)} ${i.unidad === 'kg' ? 'el kilo' : 'c/u'}${i.stock - i.cant < 0 ? ' · ⚠ no alcanza el stock' : ''}</small></div>
      <div class="cant">
        <button data-cant="-1" data-i="${n}" aria-label="Quitar de ${esc(i.nombre)}">−</button>
        <input data-i="${n}" inputmode="decimal" value="${redondear3(i.cant)}" aria-label="Cantidad de ${esc(i.nombre)}${i.unidad === 'kg' ? ' en kilos' : ''}">
        <button data-cant="1" data-i="${n}" aria-label="Agregar a ${esc(i.nombre)}">+</button>
      </div>
      <span class="monto">${soles(i.precio * i.cant)}</span>
    </li>`).join('');
  $('#carrito-vacio').hidden = carrito.length > 0;
  $('#pie-venta').hidden = carrito.length === 0;
  $('#total-venta').textContent = soles(totalCarrito());
}

// ---------- Cobro ----------
function abrirCobro() {
  if (!carrito.length) return;
  const total = totalCarrito();
  $('#cobro-total').textContent = soles(total);
  $('#recibido').value = '';
  $('#cliente-fiado').value = '';
  $('#cliente-fiado-info').textContent = '';
  document.querySelector('input[name=pago][value=efectivo]').checked = true;
  // Billetes y monedas que tienen sentido para este total.
  const opciones = [total, ...[5, 10, 20, 50, 100, 200].filter((b) => b > total)].slice(0, 5);
  $('#rapidos').innerHTML = opciones.map((b, i) => `<button type="button" data-recibido="${b}">${i === 0 ? 'Justo' : 'S/ ' + b}</button>`).join('');
  mostrarPanelPago();
  calcularVuelto();
  cargarNombresClientes();
  $('#cobro').showModal();
}

function mostrarPanelPago() {
  const m = document.querySelector('input[name=pago]:checked').value;
  $('#panel-efectivo').hidden = m !== 'efectivo';
  $('#panel-fiado').hidden = m !== 'fiado';
  if (m === 'fiado') setTimeout(() => $('#cliente-fiado').focus(), 50);
}

function calcularVuelto() {
  const recibido = num($('#recibido').value);
  const v = recibido ? redondear(recibido - totalCarrito()) : 0;
  $('#vuelto').textContent = v < 0 ? `Faltan ${soles(-v)}` : soles(v);
  $('#vuelto').classList.toggle('falta', v < 0);
}

async function cargarNombresClientes() {
  const cs = await obtenerTodos('clientes');
  $('#lista-nombres-clientes').innerHTML = cs.map((c) => `<option value="${esc(c.nombre)}">`).join('');
}

async function buscarClientePorNombre(nombre) {
  const n = sinTildes(nombre.trim());
  return (await obtenerTodos('clientes')).find((c) => sinTildes(c.nombre) === n);
}

async function confirmarCobro() {
  if (!carrito.length) return;
  const metodo = document.querySelector('input[name=pago]:checked').value;
  const total = totalCarrito();
  const pago = { pago: metodo };
  if (metodo === 'efectivo') {
    const recibido = num($('#recibido').value);
    if (recibido && recibido < total) return avisar('Lo que te dio no alcanza para el total');
    if (recibido) { pago.recibido = recibido; pago.vuelto = redondear(recibido - total); }
  }
  if (metodo === 'fiado') {
    const nombre = $('#cliente-fiado').value.trim();
    if (!nombre) { $('#cliente-fiado').focus(); return avisar('Escribe el nombre de quien se lo lleva fiado'); }
    let c = await buscarClientePorNombre(nombre);
    if (!c) { c = { nombre, telefono: '', nota: '', creado: new Date().toISOString() }; c.id = await poner('clientes', c); }
    pago.clienteId = c.id;
    pago.clienteNombre = c.nombre;
  }
  const items = carrito.map(({ codigo, nombre, precio, costo, costoEstimado, cant, unidad }) => ({ codigo, nombre, precio, costo, cant, unidad, ...(costoEstimado ? { costoEstimado } : {}) }));
  await registrarVenta(items, pago);
  carrito = [];
  pintarCarrito();
  $('#cobro').close();
  pitido();
  avisar(metodo === 'fiado' ? `Fiado a ${pago.clienteNombre}: ${soles(total)}`
    : pago.vuelto ? `Venta guardada. Vuelto: ${soles(pago.vuelto)}` : `Venta guardada: ${soles(total)}`);
}

// ---------- Productos ----------
let filtro = 'todos';

async function pintarProductos() {
  const q = sinTildes($('#buscar-producto').value.trim());
  let ps = await obtenerTodos('productos');
  $('#productos-vacio').hidden = ps.length > 0;
  if (q) ps = ps.filter((p) => sinTildes(`${p.nombre} ${p.categoria || ''} ${p.proveedor || ''} ${p.codigo}`).includes(q));
  if (filtro === 'bajo') ps = ps.filter((p) => nivel(p) === 'bajo');
  if (filtro === 'cero') ps = ps.filter((p) => nivel(p) === 'cero');
  if (filtro === 'vence') ps = ps.filter((p) => { const d = diasParaVencer(p); return d !== null && d <= 15; }).sort((a, b) => a.vence.localeCompare(b.vence));
  else ps.sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
  $('#lista-productos').innerHTML = ps.map((p) => {
    const d = diasParaVencer(p);
    const v = d === null ? '' : d < 0 ? ' · <span class="rojo">vencido</span>' : d <= 7 ? ` · <span class="rojo">vence en ${d} d</span>` : '';
    return `
    <li class="producto" data-codigo="${esc(p.codigo)}" tabindex="0" role="button">
      ${p.imagen ? `<img class="miniatura" src="${esc(p.imagen)}" alt="" loading="lazy">` : ''}
      <div class="nombre"><b>${esc(p.nombre)}</b><small>${soles(p.precio)}${p.unidad === 'kg' ? '/kg' : ''}${p.categoria ? ' · ' + esc(p.categoria) : ''}${v}</small></div>
      <span class="stock ${nivel(p)}" aria-label="Quedan ${cantTxt(p.stock, p.unidad)}">${cantTxt(p.stock, p.unidad)}</span>
    </li>`;
  }).join('');
}

let fichaActual = null, fichaOpciones = {};
// Lo que la dueña escribe (tocado) nunca se pisa. «ficha» guarda lo que se sabe del producto abierto.
let precioTocado = false, costoTocado = false;
let ficha = { existe: false, productos: [], historial: null, marca: '', costoEstimado: false, fotoPropia: false, buscando: false };

async function abrirFormulario(prod, opciones = {}) {
  fichaActual = prod;
  fichaOpciones = opciones;
  const f = $('#form-producto');
  const existe = !!prod.nombre;
  const [ps, historial] = await Promise.all([
    obtenerTodos('productos'),
    existe ? null : movimientosDe(prod.codigo).then((ms) => Precio.ultimoPrecio(prod.codigo, ms)),
  ]);
  ficha = { existe, productos: ps, historial, marca: '', costoEstimado: !!prod.costoEstimado, fotoPropia: false, buscando: !existe && !prod.codigo.startsWith('BOD-') };
  precioTocado = existe; // al editar se respeta su precio
  costoTocado = false;
  $('#ficha-titulo').textContent = existe ? 'Editar producto' : 'Producto nuevo';
  $('#ficha-codigo').textContent = prod.codigo.startsWith('BOD-') ? 'Sin código de barras (puedes imprimirle una etiqueta QR)' : 'Código: ' + prod.codigo;
  $('#ficha-fuente').textContent = '';
  f.nombre.value = prod.nombre || historial?.nombre || '';
  f.precio.value = prod.precio ?? '';
  f.costo.value = prod.costo || '';
  f.stock.value = prod.stock ?? opciones.stockInicial ?? 0;
  f.minimo.value = prod.minimo ?? 3;
  f.categoria.value = prod.categoria || historial?.categoria || '';
  f.proveedor.value = prod.proveedor || historial?.proveedor || ajustes().ultimoProveedor || '';
  f.vence.value = prod.vence || '';
  f.querySelector(`input[name=unidad][value="${prod.unidad === 'kg' ? 'kg' : 'u'}"]`).checked = true;
  f.querySelector('[data-accion=borrar-producto]').hidden = !existe;
  $('#guardar-seguir').hidden = !opciones.desdeEscaner;
  $('#guardar-normal').textContent = opciones.desdeEscaner ? 'Guardar y cerrar' : 'Guardar';
  if (!existe && opciones.foto) prod.imagen = opciones.foto;
  pintarFotoFicha(prod.imagen);
  $('#dictar').hidden = !Reconocer;
  const unicos = (arr) => arr.filter((c, i, a) => c && a.indexOf(c) === i);
  $('#categorias').innerHTML = unicos([...Object.keys(Precio.MARGEN_CATEGORIA), ...ps.map((p) => p.categoria)])
    .map((c) => `<option value="${esc(c)}">`).join('');
  $('#proveedores').innerHTML = unicos(ps.map((p) => p.proveedor)).map((c) => `<option value="${esc(c)}">`).join('');
  recalcular();
  $('#ficha').showModal();
  if (!existe && !prod.codigo.startsWith('BOD-')) autocompletar(prod.codigo);
  else f.nombre.focus();
}

function pintarFotoFicha(url) {
  const img = $('#ficha-foto');
  img.hidden = !url;
  if (url) img.src = url;
  $('#foto-texto').textContent = url ? 'Cambiar foto' : '📷 Foto';
}

async function cambiarFoto(archivo) {
  const cual = fichaActual;
  try {
    const url = fotoChica(await createImageBitmap(archivo));
    if (fichaActual !== cual) return;
    ficha.fotoPropia = true;
    cual.imagen = url;
    pintarFotoFicha(url);
  } catch { avisar('No se pudo leer esa foto. Intenta otra vez.'); }
}

// Precio y costo de la ficha. La decisión (y su orden) está en precio.js; aquí solo se pinta.
const margenPara = (categoria) => Precio.margenDe(categoria, ficha.productos, ajustes().margen);
const precioSugerido = (costo, categoria) => Precio.precioDesdeCosto(costo, margenPara(categoria).valor);

function recalcular() {
  const f = $('#form-producto');
  const categoria = f.categoria.value.trim();
  const { valor: margen, origen: origenMargen } = margenPara(categoria);
  const costoReal = costoTocado ? num(f.costo.value) : 0;
  const parecido = ficha.existe ? null : Precio.buscarParecido(
    { codigo: fichaActual.codigo, nombre: f.nombre.value, marca: ficha.marca, categoria, unidad: f.unidad.value }, ficha.productos);
  const s = Precio.sugerir({ historial: ficha.historial, parecido, costoReal, margen });

  if (!precioTocado) f.precio.value = s.precio ? s.precio.toFixed(2) : '';
  const precio = num(f.precio.value);
  if (!costoTocado && !ficha.existe) {
    // Si ella puso otro precio, el costo se estima desde ese precio (salvo que se conozca el costo real).
    const real = s.costo > 0 && !s.costoEstimado;
    const costo = real || !precioTocado ? s.costo : precio > 0 ? Precio.costoDesdePrecio(precio, margen) : 0;
    f.costo.value = costo ? costo.toFixed(2) : '';
    ficha.costoEstimado = !!costo && !real;
  }

  const notas = [];
  if (!precioTocado && s.origen === 'historial') notas.push(`Precio: el último que usaste (${fechaCorta(ficha.historial.fecha)}).`);
  if (!precioTocado && s.origen === 'parecido') notas.push(`Precio tomado de «${parecido.nombre}», que se parece. Revísalo.`);
  if (!precioTocado && s.origen === 'costo') notas.push(`Precio: costo + ${margen} %${origenMargen === 'propio' ? `, lo que sueles ganar en ${categoria}` : ''}.`);
  if (!precio && !ficha.buscando && !ficha.existe) notas.push('Escribe el precio o el costo: todavía no hay con qué calcularlo.');
  if (ficha.costoEstimado && !costoTocado) notas.push('El costo es estimado: corrígelo cuando lo sepas.');
  const segunCosto = costoReal ? Precio.precioDesdeCosto(costoReal, margen) : 0;
  const otro = segunCosto && precio && Math.abs(segunCosto - precio) > 0.004 ? segunCosto : 0;
  if (otro && precio <= costoReal) notas.push('Ojo: con ese costo no ganas nada.');
  $('#ficha-precio-nota').textContent = notas.join(' ');
  const b = $('#usar-precio');
  b.hidden = !otro;
  b.value = otro || '';
  b.textContent = otro ? `Según el costo: usar ${soles(otro)}` : '';
}

// Lleva el cursor a lo primero que falte; si la ficha está completa, al botón de guardar (así no sale el teclado).
function enfocarLoQueFalta() {
  const f = $('#form-producto');
  if (f.contains(document.activeElement) && document.activeElement.matches('input') && document.activeElement.value) return;
  const falta = !f.nombre.value.trim() || f.nombre.value.trim() === ficha.marcaPrefijo ? f.nombre : !f.precio.value ? f.precio : null;
  if (falta) { falta.focus(); const n = falta.value.length; falta.setSelectionRange?.(n, n); return; }
  (fichaOpciones.desdeEscaner ? $('#guardar-seguir') : $('#guardar-normal')).focus({ preventScroll: true });
}

// Traduce las categorías de Open Food Facts a las de la bodega.
function categoriaDesde(tags = [], base) {
  if (base === 'beauty') return 'Aseo personal';
  if (base === 'products') return 'Limpieza';
  const t = tags.join(' ');
  const reglas = [
    [/beer|wine|spirit|alcohol|liqueur|vodka|rum|pisco/, 'Licores'],
    [/dair|milk|yogurt|cheese|butter|lacteo|leche/, 'Lácteos'],
    [/beverage|drink|soda|water|juice|bebida|gaseosa|tea|coffee/, 'Bebidas'],
    [/snack|biscuit|cookie|chocolate|candies|confection|sweet|galleta|chips|crisps/, 'Golosinas'],
    [/bread|panader/, 'Panadería'],
    [/vegetable|fruit|fresh/, 'Verduras'],
    [/cereal|pasta|rice|oil|sugar|flour|canned|condiment|sauce|spice|legume|tuna|seasoning|grocer|noodle/, 'Abarrotes'],
  ];
  return reglas.find(([re]) => re.test(t))?.[1] || '';
}

// Busca el producto en las tres bases abiertas (alimentos, aseo personal y limpieza) a la vez.
const BASES = [['food', 'world.openfoodfacts.org'], ['beauty', 'world.openbeautyfacts.org'], ['products', 'world.openproductsfacts.org']];
async function buscarEnBasesAbiertas(codigo) {
  const campos = 'product_name_es,product_name,generic_name_es,brands,quantity,categories_tags,image_front_small_url';
  const ctl = new AbortController();
  setTimeout(() => ctl.abort(), 5000);
  const intentos = BASES.map(async ([base, host]) => {
    const r = await fetch(`https://${host}/api/v2/product/${codigo}.json?fields=${campos}`, { signal: ctl.signal });
    const j = await r.json();
    if (j.status !== 1 || !j.product) throw new Error('no está');
    return { base, host, p: j.product };
  });
  try { return await Promise.any(intentos); } catch { return null; } finally { setTimeout(() => ctl.abort(), 0); }
}

// Los productos de una misma empresa comparten el inicio del código de barras (prefijo GS1: en Perú, 775 + el número de la empresa).
// Si ya registró otro producto de esa empresa, se sugieren su marca, categoría y proveedor, sin internet.
async function deducirPorPrefijo(codigo) {
  if (!/^\d{12,13}$/.test(codigo)) return null;
  const ps = (await obtenerTodos('productos')).filter((p) => /^\d{12,13}$/.test(p.codigo) && p.codigo !== codigo);
  for (const n of [10, 9, 8, 7]) {
    const iguales = ps.filter((p) => p.codigo.slice(0, n) === codigo.slice(0, n));
    if (!iguales.length) continue;
    const masComun = (arr) => {
      const c = {};
      for (const x of arr.filter(Boolean)) c[x] = (c[x] || 0) + 1;
      return Object.entries(c).sort((a, b) => b[1] - a[1])[0]?.[0] || '';
    };
    // La marca es la palabra que se repite en los nombres de esa empresa (p. ej. «Gloria»).
    const palabras = iguales.map((p) => new Set(p.nombre.split(/\s+/).filter((w) => w.length > 2 && !/\d/.test(w))));
    const comunes = [...palabras[0]].filter((w) => palabras.every((s) => [...s].some((x) => sinTildes(x) === sinTildes(w))));
    const proveedor = masComun(iguales.map((p) => p.proveedor));
    // Solo se propone la marca si es segura: la palabra común también está en el proveedor, o es la única palabra común.
    const enProveedor = comunes.find((w) => sinTildes(proveedor).includes(sinTildes(w)));
    const marca = iguales.length > 1 ? enProveedor || (comunes.length === 1 ? comunes[0] : '') : '';
    return { marca, categoria: masComun(iguales.map((p) => p.categoria)), proveedor, parecidos: iguales.length, ejemplo: iguales[0].nombre };
  }
  return null;
}

async function autocompletar(codigo) {
  const f = $('#form-producto');
  const sigue = () => $('#ficha').open && fichaActual?.codigo === codigo;
  $('#ficha-titulo').focus(); // sin teclado mientras se llena sola
  const d = await deducirPorPrefijo(codigo);
  if (!sigue()) return;
  if (d) {
    if (!f.categoria.value && d.categoria) f.categoria.value = d.categoria;
    if (d.proveedor && !ficha.historial?.proveedor) f.proveedor.value = d.proveedor;
    if (!f.nombre.value && d.marca) { f.nombre.value = d.marca + ' '; ficha.marcaPrefijo = d.marca; }
    $('#ficha-fuente').textContent = `Es de la misma empresa que «${d.ejemplo}»${d.parecidos > 1 ? ` y ${d.parecidos - 1} más` : ''}: puse su categoría y proveedor.`;
  }
  if (!navigator.onLine || !/^\d{8,14}$/.test(codigo)) { ficha.buscando = false; recalcular(); enfocarLoQueFalta(); return; }
  const previo = $('#ficha-fuente').textContent;
  $('#ficha-fuente').textContent = (previo ? previo + ' ' : '') + 'Buscando más datos…';
  recalcular();
  const r = await buscarEnBasesAbiertas(codigo);
  if (!sigue()) return;
  ficha.buscando = false;
  if (!r) {
    const falta = !f.nombre.value.trim() || f.nombre.value.trim() === ficha.marcaPrefijo;
    $('#ficha-fuente').textContent = [previo, falta ? 'Escribe o dicta 🎤 el nombre una sola vez y quedará guardado.' : ''].filter(Boolean).join(' ');
    recalcular();
    enfocarLoQueFalta();
    return;
  }
  if (d?.marca && f.nombre.value.trim() === d.marca) f.nombre.value = '';
  const { p, base, host } = r;
  const nombreBase = (p.product_name_es || p.product_name || p.generic_name_es || '').trim();
  const marca = (p.brands || '').split(',')[0].trim();
  const nombre = Precio.armarNombre(nombreBase, marca, p.quantity);
  ficha.marca = marca;
  if (!f.nombre.value && nombre) f.nombre.value = nombre.slice(0, 80);
  if (!f.categoria.value) f.categoria.value = categoriaDesde(p.categories_tags, base);
  if (p.image_front_small_url && !ficha.fotoPropia) { fichaActual.imagen = p.image_front_small_url; pintarFotoFicha(p.image_front_small_url); }
  $('#ficha-fuente').textContent = `Datos de ${host.replace('world.', '')}. Revisa que sea el producto.`;
  recalcular();
  enfocarLoQueFalta();
}

async function guardarFormulario(e, seguir = false) {
  e?.preventDefault?.();
  const f = $('#form-producto');
  if (!f.reportValidity()) return;
  const antes = await obtener('productos', fichaActual.codigo);
  const prod = {
    ...(antes || {}),
    codigo: fichaActual.codigo,
    nombre: f.nombre.value.trim(),
    precio: redondear(num(f.precio.value)),
    costo: redondear(num(f.costo.value)),
    unidad: f.unidad.value,
    stock: redondear3(num(f.stock.value)),
    minimo: redondear3(num(f.minimo.value)),
    categoria: f.categoria.value.trim(),
    proveedor: f.proveedor.value.trim(),
    vence: f.vence.value || '',
    imagen: fichaActual.imagen || antes?.imagen || '',
    creado: antes?.creado || new Date().toISOString(),
  };
  if (prod.costo > 0 && !costoTocado && ficha.costoEstimado) prod.costoEstimado = true; else delete prod.costoEstimado;
  if (prod.proveedor) guardarAjuste('ultimoProveedor', prod.proveedor);
  const dif = redondear3(prod.stock - (antes?.stock || 0));
  const mov = dif ? { tipo: antes ? 'ajuste' : 'entrada', cantidad: dif, precio: prod.precio, costo: prod.costo } : null;
  await guardarProducto(prod, mov);
  $('#ficha').close();
  pitido();
  if (fichaOpciones.desdeEscaner) {
    if (fichaOpciones.luegoAlCarrito) agregarAlCarrito(prod);
    if (modoEscaner === 'mercaderia' && !antes && prod.stock > 0) recepcion[prod.codigo] = prod.stock;
    if (seguir && $('#escaner').open) {
      pausarEscaner(false);
      mostrarFlash(`${prod.nombre} guardado`);
      pintarEscaneados();
      return;
    }
    cerrarEscaner();
    if (fichaOpciones.luegoAlCarrito) irA('vender');
  } else if (fichaOpciones.luegoAlCarrito) { irA('vender'); agregarAlCarrito(prod); }
  avisar(antes ? 'Cambios guardados' : 'Producto registrado');
  refrescar();
}

function cancelarFicha() {
  $('#ficha').close();
  if (fichaOpciones.desdeEscaner && $('#escaner').open) pausarEscaner(false);
}

async function borrarProducto() {
  if (!fichaActual || !confirm(`¿Borrar «${fichaActual.nombre}»? Las ventas pasadas se conservan.`)) return;
  // Queda su último precio en los movimientos: si vuelve a registrar ese código, la ficha sale llena.
  const p = await obtener('productos', fichaActual.codigo);
  await tx(['productos', 'movimientos'], 'readwrite', (t) => {
    t.objectStore('productos').delete(fichaActual.codigo);
    if (p) t.objectStore('movimientos').add({ fecha: new Date().toISOString(), codigo: p.codigo, nombre: p.nombre, tipo: 'borrado', cantidad: 0, precio: p.precio, costo: p.costo, categoria: p.categoria, proveedor: p.proveedor, ...(p.costoEstimado ? { costoEstimado: true } : {}) });
  });
  $('#ficha').close();
  avisar('Producto borrado');
  refrescar();
}

let detalleActual = null;
function abrirDetalle(p) {
  detalleActual = p;
  const d = diasParaVencer(p);
  $('#detalle-nombre').textContent = p.nombre;
  $('#detalle-info').textContent = [
    soles(p.precio) + (p.unidad === 'kg' ? ' el kilo' : ''),
    p.costo ? (p.costoEstimado ? 'costo estimado ' : 'costó ') + soles(p.costo) : '',
    p.costo ? `ganas ${p.costoEstimado ? 'más o menos ' : ''}${soles(p.precio - p.costo)} (${Math.round(((p.precio - p.costo) / p.precio) * 100)} %)` : '',
    p.proveedor ? 'proveedor: ' + p.proveedor : '',
    d === null ? '' : d < 0 ? 'VENCIDO' : `vence en ${d} días`,
  ].filter(Boolean).join(' · ');
  $('#detalle-stock').textContent = cantTxt(p.stock, p.unidad);
  $('#detalle-cant-label').textContent = p.unidad === 'kg' ? '¿Cuántos kilos llegaron?' : '¿Cuántos llegaron?';
  $('#detalle-cant').value = 1;
  $('#detalle-costo').value = '';
  $('#detalle').showModal();
}

async function registrarEntrada() {
  const n = redondear3(num($('#detalle-cant').value));
  if (n <= 0) return avisar('Pon cuántos llegaron');
  const p = await obtener('productos', detalleActual.codigo);
  p.stock = redondear3((p.stock || 0) + n);
  const costo = num($('#detalle-costo').value);
  if (costo > 0) { p.costo = redondear(costo); delete p.costoEstimado; }
  await guardarProducto(p, { tipo: 'entrada', cantidad: n, precio: p.precio, costo: p.costo });
  $('#detalle').close();
  pitido();
  avisar(`+${cantTxt(n, p.unidad)} ${p.nombre}. Ahora hay ${cantTxt(p.stock, p.unidad)}.`);
  refrescar();
}

// ---------- Dictado por voz (nombre del producto) ----------
const Reconocer = window.SpeechRecognition || window.webkitSpeechRecognition;
function dictarNombre() {
  if (!Reconocer) return avisar('Este celular no permite dictar aquí. Escribe el nombre.');
  const r = new Reconocer();
  r.lang = 'es-PE';
  r.interimResults = false;
  r.maxAlternatives = 1;
  const b = $('#dictar');
  b.classList.add('on'); b.setAttribute('aria-label', 'Escuchando…');
  r.onresult = (e) => {
    let t = e.results[0][0].transcript.trim();
    t = t.charAt(0).toUpperCase() + t.slice(1);
    const f = $('#form-producto');
    const actual = f.nombre.value.trim();
    f.nombre.value = (actual && !sinTildes(t).startsWith(sinTildes(actual)) ? actual + ' ' : '') + t;
    recalcular();
    enfocarLoQueFalta();
  };
  r.onerror = (e) => avisar(e.error === 'not-allowed' ? 'Dale permiso al micrófono para dictar' : 'No te escuché bien, intenta otra vez');
  r.onend = () => { b.classList.remove('on'); b.setAttribute('aria-label', 'Dictar el nombre'); };
  r.start();
}

// ---------- Fiado ----------
async function deudas() {
  const [cs, vs, as] = await Promise.all([obtenerTodos('clientes'), obtenerTodos('ventas'), obtenerTodos('abonos')]);
  const deuda = Object.fromEntries(cs.map((c) => [c.id, 0]));
  for (const v of vs) if (v.pago === 'fiado' && !v.anulada && v.clienteId in deuda) deuda[v.clienteId] += v.total;
  for (const a of as) if (a.clienteId in deuda) deuda[a.clienteId] -= a.monto;
  return { cs, vs, as, deuda };
}

async function pintarClientes() {
  const { cs, deuda } = await deudas();
  const q = sinTildes($('#buscar-cliente').value.trim());
  const lista = cs.filter((c) => !q || sinTildes(c.nombre).includes(q))
    .sort((a, b) => deuda[b.id] - deuda[a.id] || a.nombre.localeCompare(b.nombre, 'es'));
  const total = Object.values(deuda).reduce((s, d) => s + Math.max(d, 0), 0);
  const conDeuda = cs.filter((c) => deuda[c.id] > 0.004).length;
  $('#f-total').textContent = soles(total);
  $('#f-n').textContent = conDeuda ? `${conDeuda} cliente${conDeuda === 1 ? '' : 's'} con deuda` : 'Nadie te debe 👍';
  $('#clientes-vacio').hidden = cs.length > 0;
  $('#lista-clientes').innerHTML = lista.map((c) => `
    <li class="producto" data-cliente="${c.id}" tabindex="0" role="button">
      <div class="nombre"><b>${esc(c.nombre)}</b><small>${esc(c.nota || c.telefono || '')}</small></div>
      <span class="stock ${deuda[c.id] > 0.004 ? 'bajo' : ''}">${soles(Math.max(deuda[c.id], 0))}</span>
    </li>`).join('');
}

let clienteActual = null;
async function abrirCliente(id) {
  const { cs, vs, as, deuda } = await deudas();
  clienteActual = cs.find((c) => c.id === id);
  if (!clienteActual) return;
  clienteActual.deuda = redondear(deuda[id]);
  $('#cliente-nombre').textContent = clienteActual.nombre;
  $('#cliente-deuda').textContent = soles(Math.max(clienteActual.deuda, 0));
  $('#abono-monto').value = '';
  $('#boton-recordar').hidden = clienteActual.deuda <= 0;
  const movs = [
    ...vs.filter((v) => v.pago === 'fiado' && v.clienteId === id).map((v) => ({ fecha: v.fecha, txt: v.items.map((i) => i.nombre).join(', '), monto: v.total, anulada: v.anulada })),
    ...as.filter((a) => a.clienteId === id).map((a) => ({ fecha: a.fecha, txt: `Pagó (${PAGO[a.metodo] || a.metodo})`, monto: -a.monto, abonoId: a.id })),
  ].sort((a, b) => b.fecha.localeCompare(a.fecha));
  $('#cliente-movs').innerHTML = movs.length ? movs.map((m) => `
    <li${m.anulada ? ' class="anulada"' : ''}><span class="nombre">${esc(m.txt)}<br><small>${fechaCorta(m.fecha)} ${hora(m.fecha)}${m.anulada ? ' · anulada' : ''}</small></span>
    <b class="${m.monto < 0 ? 'verde' : ''}">${m.monto < 0 ? '− ' + soles(-m.monto) : soles(m.monto)}</b>
    ${m.abonoId ? `<button class="mini" data-borrar-abono="${m.abonoId}" aria-label="Borrar este pago">✕</button>` : ''}</li>`).join('')
    : '<li>Sin movimientos</li>';
  if (!$('#cliente').open) $('#cliente').showModal();
}

async function registrarAbono(todo = false) {
  if (!clienteActual) return;
  const monto = todo ? clienteActual.deuda : redondear(num($('#abono-monto').value));
  if (monto <= 0) return avisar(todo ? 'No tiene deuda' : 'Pon cuánto te pagó');
  await poner('abonos', { clienteId: clienteActual.id, monto, metodo: $('#abono-metodo').value, fecha: new Date().toISOString() });
  pitido();
  avisar(`${clienteActual.nombre} pagó ${soles(monto)}`);
  await abrirCliente(clienteActual.id);
  refrescar();
}

function recordarCliente() {
  const c = clienteActual;
  if (!c) return;
  abrirWhatsApp(`Hola ${c.nombre.split(' ')[0]}, te saluda ${nombreBodega()}. Te recuerdo que tienes una cuenta pendiente de ${soles(c.deuda)}. ¡Gracias!`, c.telefono);
}

let clienteEditando = null;
function abrirFichaCliente(c = null) {
  clienteEditando = c;
  const f = $('#form-cliente');
  $('#fc-titulo').textContent = c ? 'Editar cliente' : 'Nuevo cliente';
  f.nombre.value = c?.nombre || '';
  f.telefono.value = c?.telefono || '';
  f.nota.value = c?.nota || '';
  $('#ficha-cliente').showModal();
  f.nombre.focus();
}

async function guardarCliente(e) {
  e.preventDefault();
  const f = e.target;
  if (!f.reportValidity()) return;
  const nombre = f.nombre.value.trim();
  const otro = await buscarClientePorNombre(nombre);
  if (otro && otro.id !== clienteEditando?.id) return avisar('Ya hay un cliente con ese nombre');
  const c = { ...(clienteEditando || { creado: new Date().toISOString() }), nombre, telefono: f.telefono.value.trim(), nota: f.nota.value.trim() };
  delete c.deuda;
  c.id = await poner('clientes', c);
  $('#ficha-cliente').close();
  avisar('Cliente guardado');
  if ($('#cliente').open) await abrirCliente(c.id);
  refrescar();
}

// ---------- Gastos ----------
async function guardarGasto(e) {
  e.preventDefault();
  const f = e.target;
  if (!f.reportValidity()) return;
  await poner('gastos', { monto: redondear(num(f.monto.value)), concepto: f.concepto.value, nota: f.nota.value.trim(), caja: f.caja.checked, fecha: new Date().toISOString() });
  $('#gasto').close();
  avisar('Gasto guardado');
  refrescar();
}

// ---------- Resumen ----------
let periodo = 'hoy';

function rangoPeriodo() {
  const hoy = new Date();
  const desde = new Date(hoy);
  if (periodo === 'semana') desde.setDate(hoy.getDate() - 6);
  if (periodo === 'mes') desde.setDate(1);
  return diaLocal(desde);
}

async function pintarResumen() {
  const [ps, ventasT, gastosT, abonosT] = await Promise.all([obtenerTodos('productos'), obtenerTodos('ventas'), obtenerTodos('gastos'), obtenerTodos('abonos')]);
  const hoy = hoyLocal();
  const desde = rangoPeriodo();
  const enRango = (f) => { const d = diaLocal(f); return d >= desde && d <= hoy; };
  const ventas = ventasT.filter((v) => !v.anulada && enRango(v.fecha));
  const gastos = gastosT.filter((g) => enRango(g.fecha));
  const vendido = ventas.reduce((s, v) => s + v.total, 0);
  const ganancia = ventas.reduce((s, v) => s + v.items.reduce((a, it) => a + (it.precio - (it.costo || 0)) * it.cant, 0), 0);
  const gastado = gastos.reduce((s, g) => s + g.monto, 0);
  $('#r-vendido').textContent = soles(vendido);
  $('#r-n').textContent = `${ventas.length} venta${ventas.length === 1 ? '' : 's'}`;
  $('#r-ganancia').textContent = soles(ganancia);
  $('#r-ganancia-nota').textContent = ventas.some((v) => v.items.some((it) => it.costoEstimado)) ? 'aproximada: hay costos estimados' : 'precio − costo';
  $('#r-gastos').textContent = soles(gastado);
  $('#r-gastos-n').textContent = `${gastos.length} gasto${gastos.length === 1 ? '' : 's'}`;
  $('#r-neto').textContent = soles(ganancia - gastado);
  $('#r-neto').classList.toggle('rojo', ganancia - gastado < 0);

  // Caja de hoy (siempre hoy, sin importar el periodo elegido)
  const vHoy = ventasT.filter((v) => !v.anulada && diaLocal(v.fecha) === hoy);
  const suma = (arr) => arr.reduce((s, v) => s + v.total, 0);
  const porPago = (m) => suma(vHoy.filter((v) => (v.pago || 'efectivo') === m));
  const abonosEf = abonosT.filter((a) => diaLocal(a.fecha) === hoy && a.metodo === 'efectivo').reduce((s, a) => s + a.monto, 0);
  const gastosCaja = gastosT.filter((g) => diaLocal(g.fecha) === hoy && g.caja !== false).reduce((s, g) => s + g.monto, 0);
  const inicial = num(localStorage.getItem('caja-' + hoy));
  if (document.activeElement !== $('#caja-inicial')) $('#caja-inicial').value = inicial ? inicial.toFixed(2) : '';
  $('#c-efectivo').textContent = soles(porPago('efectivo'));
  $('#c-abonos').textContent = soles(abonosEf);
  $('#c-gastos').textContent = '− ' + soles(gastosCaja);
  $('#c-cajon').textContent = soles(inicial + porPago('efectivo') + abonosEf - gastosCaja);
  $('#c-yape').textContent = soles(porPago('yape'));
  $('#c-plin').textContent = soles(porPago('plin'));
  $('#c-fiado').textContent = soles(porPago('fiado'));

  // Gráfico: 7 últimos días (o días del mes)
  const nDias = periodo === 'mes' ? new Date().getDate() : 7;
  const dias = [...Array(nDias)].map((_, i) => { const d = new Date(); d.setDate(d.getDate() - (nDias - 1) + i); return diaLocal(d); });
  const porDia = Object.fromEntries(dias.map((d) => [d, 0]));
  for (const v of ventasT) if (!v.anulada && diaLocal(v.fecha) in porDia) porDia[diaLocal(v.fecha)] += v.total;
  const max = Math.max(...Object.values(porDia), 1);
  const etiqueta = (d) => (nDias > 7 ? String(+d.slice(8)) : new Date(d + 'T12:00').toLocaleDateString('es-PE', { weekday: 'short' }).replace('.', ''));
  $('#grafico').innerHTML = dias.map((d) => `
    <div class="col ${d === hoy ? 'hoy' : ''}">
      <span class="valor">${porDia[d] && nDias <= 7 ? Math.round(porDia[d]) : ''}</span>
      <div class="barra-g" style="height:${(porDia[d] / max) * 80}%"></div>
      <span>${etiqueta(d)}</span>
    </div>`).join('');
  $('#grafico').setAttribute('aria-label', 'Ventas por día: ' + dias.map((d) => `${d} ${soles(porDia[d])}`).join(', '));

  // Ventas del periodo (incluye anuladas, tachadas)
  const lista = ventasT.filter((v) => enRango(v.fecha)).sort((a, b) => b.id - a.id);
  $('#h-titulo').textContent = `(${lista.length})`;
  $('#r-ventas').innerHTML = lista.length ? lista.slice(0, 60).map((v) => `
    <li class="producto${v.anulada ? ' anulada' : ''}" data-venta="${v.id}" tabindex="0" role="button">
      <span class="nombre">${esc(v.items.map((i) => i.nombre).join(', '))}<br><small>${periodo === 'hoy' ? '' : fechaCorta(v.fecha) + ' '}${hora(v.fecha)} · ${PAGO[v.pago || 'efectivo']}${v.clienteNombre ? ' · ' + esc(v.clienteNombre) : ''}${v.anulada ? ' · anulada' : ''}</small></span>
      <b>${soles(v.total)}</b></li>`).join('') : '<li>Sin ventas en este periodo</li>';

  $('#r-lista-gastos').innerHTML = gastos.length ? gastos.sort((a, b) => b.id - a.id).map((g) => `
    <li><span class="nombre">${esc(g.concepto)}${g.nota ? ' · ' + esc(g.nota) : ''}<br><small>${fechaCorta(g.fecha)} ${hora(g.fecha)}</small></span>
    <b>${soles(g.monto)}</b><button class="mini" data-borrar-gasto="${g.id}" aria-label="Borrar gasto">✕</button></li>`).join('') : '<li>Sin gastos en este periodo</li>';

  const bajos = ps.filter((p) => nivel(p)).sort((a, b) => a.stock - b.stock);
  $('#r-bajos').innerHTML = bajos.length
    ? bajos.map((p) => `<li><span class="nombre">${esc(p.nombre)}${p.proveedor ? '<br><small>' + esc(p.proveedor) + '</small>' : ''}</span><span class="stock ${nivel(p)}">${cantTxt(p.stock, p.unidad)}</span></li>`).join('')
    : '<li>Todo con stock suficiente 👍</li>';
  $('#boton-compras').hidden = bajos.length === 0;

  const vence = ps.map((p) => ({ p, d: diasParaVencer(p) })).filter((x) => x.d !== null && x.d <= 15).sort((a, b) => a.d - b.d);
  $('#r-vence').innerHTML = vence.length
    ? vence.map(({ p, d }) => `<li><span class="nombre">${esc(p.nombre)}<br><small>${new Date(p.vence + 'T12:00').toLocaleDateString('es-PE')}</small></span><b class="${d <= 7 ? 'rojo' : ''}">${d < 0 ? 'vencido' : d === 0 ? 'vence hoy' : `en ${d} d`}</b></li>`).join('')
    : '<li>Nada por vencer en 15 días</li>';

  const top = {};
  for (const v of ventas) for (const it of v.items) {
    top[it.nombre] ||= { cant: 0, monto: 0, unidad: it.unidad };
    top[it.nombre].cant += it.cant; top[it.nombre].monto += it.precio * it.cant;
  }
  const topL = Object.entries(top).sort((a, b) => b[1].monto - a[1].monto).slice(0, 8);
  $('#r-top').innerHTML = topL.length
    ? topL.map(([n, x], i) => `<li><span class="nombre">${i + 1}. ${esc(n)}<br><small>${cantTxt(x.cant, x.unidad)} vendidos</small></span><b>${soles(x.monto)}</b></li>`).join('')
    : '<li>Aún no hay ventas en este periodo</li>';
}

async function enviarListaCompras() {
  const ps = (await obtenerTodos('productos')).filter((p) => nivel(p));
  const grupos = {};
  for (const p of ps) (grupos[p.proveedor || 'Sin proveedor'] ||= []).push(p);
  const texto = `Lista de compras — ${nombreBodega()} (${new Date().toLocaleDateString('es-PE')})\n` +
    Object.entries(grupos).map(([prov, arr]) => `\n*${prov}*\n` + arr.map((p) => `• ${p.nombre} (quedan ${cantTxt(p.stock, p.unidad)})`).join('\n')).join('\n');
  abrirWhatsApp(texto);
}

let ventaActual = null;
async function abrirVenta(id) {
  const v = await obtener('ventas', id);
  if (!v) return;
  ventaActual = v;
  $('#venta-titulo').textContent = `Venta de las ${hora(v.fecha)}`;
  $('#venta-info').textContent = [new Date(v.fecha).toLocaleDateString('es-PE', { dateStyle: 'full' }), PAGO[v.pago || 'efectivo'],
    v.clienteNombre ? 'fiado a ' + v.clienteNombre : '', v.recibido ? `pagó con ${soles(v.recibido)}, vuelto ${soles(v.vuelto)}` : '',
    v.anulada ? 'ANULADA' : ''].filter(Boolean).join(' · ');
  $('#venta-items').innerHTML = v.items.map((i) => `<li><span class="nombre">${esc(i.nombre)}<br><small>${cantTxt(i.cant, i.unidad)} × ${soles(i.precio)}</small></span><b>${soles(i.cant * i.precio)}</b></li>`).join('');
  $('#venta-total').textContent = soles(v.total);
  $('#boton-anular').hidden = !!v.anulada;
  $('#venta').showModal();
}

// ---------- Etiquetas QR ----------
async function abrirEtiquetas() {
  const ps = (await obtenerTodos('productos')).sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
  if (!ps.length) return avisar('Primero registra productos');
  $('#et-lista').innerHTML = ps.map((p) => `
    <li><label><input type="checkbox" value="${esc(p.codigo)}" ${p.codigo.startsWith('BOD-') ? 'checked' : ''}>
    <span class="nombre">${esc(p.nombre)}<br><small>${soles(p.precio)}${p.unidad === 'kg' ? '/kg' : ''}${p.codigo.startsWith('BOD-') ? ' · sin código' : ''}</small></span></label></li>`).join('');
  $('#etiquetas').showModal();
}

async function imprimirEtiquetas() {
  const marcados = $$('#et-lista input:checked').map((i) => i.value);
  if (!marcados.length) return avisar('Marca al menos un producto');
  const ps = await obtenerTodos('productos');
  const sel = marcados.map((c) => ps.find((p) => p.codigo === c)).filter(Boolean);
  $('#zona-impresion').innerHTML = `<div class="hoja-etiquetas">${sel.map((p) => {
    const q = qrcode(0, 'M');
    q.addData(p.codigo);
    q.make();
    return `<div class="etiqueta">${q.createSvgTag({ cellSize: 3, margin: 2, scalable: true })}
      <div><b>${esc(p.nombre)}</b><span class="precio">${soles(p.precio)}${p.unidad === 'kg' ? ' el kg' : ''}</span><small>${esc(nombreBodega() === 'la bodega' ? '' : nombreBodega())}</small></div></div>`;
  }).join('')}</div>`;
  $('#etiquetas').close();
  setTimeout(() => window.print(), 100);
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
  const datos = { app: 'mi-bodega', version: 2, fecha: new Date().toISOString(), ajustes: ajustes() };
  for (const s of STORES) datos[s] = await obtenerTodos(s);
  descargar(`bodega-copia-${hoyLocal()}.json`, JSON.stringify(datos), 'application/json');
  localStorage.setItem('ultimoRespaldo', datos.fecha);
  pintarInfo();
}

async function exportarProductos() {
  const ps = await obtenerTodos('productos');
  const filas = [['Código', 'Nombre', 'Categoría', 'Proveedor', 'Unidad', 'Precio', 'Costo', 'Stock', 'Mínimo', 'Vence', 'Costo estimado']]
    .concat(ps.map((p) => [p.codigo, p.nombre, p.categoria, p.proveedor, p.unidad === 'kg' ? 'kg' : 'unidad', p.precio.toFixed(2), (p.costo || 0).toFixed(2), p.stock, p.minimo, p.vence, p.costoEstimado ? 'sí' : '']));
  descargar(`productos-${hoyLocal()}.csv`, csv(filas), 'text/csv');
}

async function exportarVentas() {
  const vs = await obtenerTodos('ventas');
  const filas = [['Venta', 'Fecha', 'Hora', 'Pago', 'Cliente', 'Producto', 'Cantidad', 'Precio', 'Subtotal', 'Costo', 'Anulada', 'Costo estimado']];
  for (const v of vs) for (const it of v.items) {
    filas.push([v.id, diaLocal(v.fecha), hora(v.fecha), PAGO[v.pago || 'efectivo'], v.clienteNombre || '', it.nombre, it.cant, it.precio.toFixed(2), (it.precio * it.cant).toFixed(2), ((it.costo || 0) * it.cant).toFixed(2), v.anulada ? 'sí' : '', it.costoEstimado ? 'sí' : '']);
  }
  descargar(`ventas-${hoyLocal()}.csv`, csv(filas), 'text/csv');
}

async function exportarFiado() {
  const { cs, deuda } = await deudas();
  const filas = [['Cliente', 'Celular', 'Nota', 'Debe']].concat(cs.map((c) => [c.nombre, c.telefono, c.nota, redondear(Math.max(deuda[c.id], 0)).toFixed(2)]));
  descargar(`fiado-${hoyLocal()}.csv`, csv(filas), 'text/csv');
}

async function restaurar(archivo) {
  try {
    const d = JSON.parse(await archivo.text());
    if (d.app !== 'mi-bodega' || !Array.isArray(d.productos)) throw new Error('formato');
    if (!confirm(`Esta copia tiene ${d.productos.length} productos, ${d.ventas?.length || 0} ventas y ${d.clientes?.length || 0} clientes (${new Date(d.fecha).toLocaleString('es-PE')}). Reemplazará lo que hay ahora en el celular. ¿Seguir?`)) return;
    await tx(STORES, 'readwrite', (t) => {
      for (const s of STORES) {
        const st = t.objectStore(s);
        st.clear();
        for (const x of d[s] || []) st.put(x);
      }
    });
    if (d.ajustes) localStorage.setItem('ajustes', JSON.stringify(d.ajustes));
    aplicarAjustes();
    avisar('Copia recuperada');
    irA('productos');
  } catch {
    avisar('Ese archivo no es una copia de Mi Bodega');
  }
}

async function pintarInfo() {
  const u = localStorage.getItem('ultimoRespaldo');
  const dias = u ? Math.floor((Date.now() - new Date(u)) / 86400000) : null;
  const hayDatos = (await obtenerTodos('ventas')).length > 0;
  $('#aviso-copia').hidden = !(hayDatos && (dias === null || dias >= 7));
  $('#aviso-copia').textContent = dias === null ? 'Todavía no has guardado ninguna copia.' : `Tu última copia es de hace ${dias} días.`;
  const persist = await navigator.storage?.persisted?.();
  $('#info-almacen').textContent = (u ? `Última copia: ${new Date(u).toLocaleString('es-PE')}. ` : '')
    + (persist ? 'El celular no borrará estos datos por falta de espacio.' : '');
}

function aplicarAjustes() {
  const a = ajustes();
  document.documentElement.classList.toggle('letra-grande', !!a.letraGrande);
  $('#letra-grande').checked = !!a.letraGrande;
  $('#sonido').checked = a.sonido !== false;
  $('#nombre-bodega').value = a.nombre || '';
  $('#margen').value = a.margen ?? '';
}

// ---------- Búsqueda en venta ----------
async function sugerirVenta() {
  const q = sinTildes($('#buscar-venta').value.trim());
  const ul = $('#sugerencias-venta');
  if (q.length < 2) { ul.innerHTML = ''; return; }
  const ps = (await obtenerTodos('productos')).filter((p) => sinTildes(`${p.nombre} ${p.codigo}`).includes(q)).slice(0, 6);
  ul.innerHTML = ps.length
    ? ps.map((p) => `<li><button data-agregar="${esc(p.codigo)}"><span>${esc(p.nombre)}</span><b>${soles(p.precio)}${p.unidad === 'kg' ? '/kg' : ''}</b></button></li>`).join('')
    : '<li class="pequeno" style="padding:8px">No encontrado. Regístralo en «Productos».</li>';
}

// ---------- Instalar en la pantalla de inicio ----------
let avisoInstalar = null;
function prepararInstalacion() {
  const instalada = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  if (instalada || localStorage.getItem('noInstalar')) return;
  if (/iphone|ipad|ipod/i.test(navigator.userAgent)) {
    $('#instalar-texto').textContent = 'Toca el botón Compartir (el cuadrito con la flecha) y luego «Agregar a inicio».';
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

// ---------- Eventos ----------
function eventos() {
  $('.nav').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) irA(b.dataset.vista); });

  const acciones = {
    'escanear-venta': () => abrirEscaner('venta'),
    'escanear-producto': () => abrirEscaner('producto'),
    'escanear-mercaderia': () => abrirEscaner('mercaderia'),
    'zoom': cambiarZoom,
    'guardar-seguir': () => guardarFormulario(null, true),
    'cerrar-escaner': cerrarEscaner,
    'linterna': alternarLinterna,
    'nuevo-sin-codigo': () => abrirFormulario({ codigo: 'BOD-' + Date.now().toString(36).toUpperCase() }),
    'cerrar-ficha': cancelarFicha,
    'borrar-producto': borrarProducto,
    'cerrar-detalle': () => $('#detalle').close(),
    'entrada': registrarEntrada,
    'editar': () => { $('#detalle').close(); abrirFormulario(detalleActual); },
    'abrir-cobro': abrirCobro,
    'cerrar-cobro': () => $('#cobro').close(),
    'confirmar-cobro': confirmarCobro,
    'vaciar-carrito': () => { if (confirm('¿Cancelar esta venta?')) { carrito = []; pintarCarrito(); } },
    'nuevo-cliente': () => abrirFichaCliente(),
    'editar-cliente': () => abrirFichaCliente(clienteActual),
    'cerrar-ficha-cliente': () => $('#ficha-cliente').close(),
    'cerrar-cliente': () => $('#cliente').close(),
    'registrar-abono': () => registrarAbono(false),
    'abono-todo': () => registrarAbono(true),
    'recordar-cliente': recordarCliente,
    'nuevo-gasto': () => { $('#form-gasto').reset(); $('#gasto').showModal(); $('#form-gasto').monto.focus(); },
    'cerrar-gasto': () => $('#gasto').close(),
    'cerrar-venta': () => $('#venta').close(),
    'anular-venta': async () => {
      if (!ventaActual || !confirm(`¿Anular esta venta de ${soles(ventaActual.total)}? Los productos vuelven al stock.`)) return;
      await anularVenta(ventaActual.id);
      $('#venta').close();
      avisar('Venta anulada');
      refrescar();
    },
    'lista-compras': enviarListaCompras,
    'abrir-etiquetas': abrirEtiquetas,
    'cerrar-etiquetas': () => $('#etiquetas').close(),
    'et-sin-codigo': () => $$('#et-lista input').forEach((i) => { i.checked = i.value.startsWith('BOD-'); }),
    'et-ninguno': () => $$('#et-lista input').forEach((i) => { i.checked = false; }),
    'imprimir-etiquetas': imprimirEtiquetas,
    'respaldo': respaldo,
    'exportar-productos': exportarProductos,
    'exportar-ventas': exportarVentas,
    'exportar-fiado': exportarFiado,
    'instalar': instalar,
    'dictar': dictarNombre,
    'actualizar-app': async () => {
      avisar('Buscando actualización…');
      const r = await navigator.serviceWorker?.getRegistration();
      await r?.update();
      for (const k of await caches.keys()) await caches.delete(k);
      sessionStorage.setItem('recargada', '1');
      location.reload();
    },
    'no-instalar': () => { localStorage.setItem('noInstalar', '1'); $('#instalar').hidden = true; },
  };
  document.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-accion]');
    if (b) return acciones[b.dataset.accion]?.();
    const g = e.target.closest('[data-borrar-gasto]');
    if (g && confirm('¿Borrar este gasto?')) { await borrar('gastos', +g.dataset.borrarGasto); refrescar(); return; }
    const a = e.target.closest('[data-borrar-abono]');
    if (a && confirm('¿Borrar este pago? La deuda vuelve a subir.')) { await borrar('abonos', +a.dataset.borrarAbono); await abrirCliente(clienteActual.id); refrescar(); }
  });

  // Carrito: botones − / + y cantidad escrita a mano
  $('#carrito').addEventListener('click', (e) => {
    const b = e.target.closest('[data-cant]');
    if (!b) return;
    const it = carrito[+b.dataset.i];
    it.cant = redondear3(it.cant + +b.dataset.cant * (it.unidad === 'kg' ? 0.25 : 1));
    if (it.cant <= 0) carrito.splice(+b.dataset.i, 1);
    pintarCarrito();
  });
  $('#carrito').addEventListener('change', (e) => {
    const inp = e.target.closest('input[data-i]');
    if (!inp) return;
    const it = carrito[+inp.dataset.i];
    const v = redondear3(num(inp.value));
    if (v <= 0) carrito.splice(+inp.dataset.i, 1); else it.cant = it.unidad === 'kg' ? v : Math.max(1, Math.round(v));
    pintarCarrito();
  });

  $('#buscar-venta').addEventListener('input', sugerirVenta);
  $('#sugerencias-venta').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-agregar]');
    if (!b) return;
    $('#buscar-venta').value = '';
    $('#sugerencias-venta').innerHTML = '';
    agregarAlCarrito(await obtener('productos', b.dataset.agregar));
  });

  // Cobro
  $('#cobro').addEventListener('change', (e) => { if (e.target.name === 'pago') mostrarPanelPago(); });
  $('#recibido').addEventListener('input', calcularVuelto);
  $('#rapidos').addEventListener('click', (e) => {
    const b = e.target.closest('[data-recibido]');
    if (b) { $('#recibido').value = (+b.dataset.recibido).toFixed(2); calcularVuelto(); }
  });
  $('#cliente-fiado').addEventListener('input', async () => {
    const n = $('#cliente-fiado').value.trim();
    if (!n) return ($('#cliente-fiado-info').textContent = '');
    const c = await buscarClientePorNombre(n);
    if (!c) return ($('#cliente-fiado-info').textContent = 'Cliente nuevo: se creará al guardar.');
    const { deuda } = await deudas();
    $('#cliente-fiado-info').textContent = `Ya debe ${soles(Math.max(deuda[c.id], 0))}. Con esta venta: ${soles(Math.max(deuda[c.id], 0) + totalCarrito())}.`;
  });

  $('#buscar-producto').addEventListener('input', pintarProductos);
  $('#buscar-cliente').addEventListener('input', pintarClientes);
  $('[aria-label=Filtrar]').addEventListener('click', (e) => {
    const b = e.target.closest('[data-filtro]');
    if (!b) return;
    filtro = b.dataset.filtro;
    $$('[data-filtro]').forEach((x) => x.setAttribute('aria-checked', x === b));
    pintarProductos();
  });
  $('[aria-label=Periodo]').addEventListener('click', (e) => {
    const b = e.target.closest('[data-periodo]');
    if (!b) return;
    periodo = b.dataset.periodo;
    $$('[data-periodo]').forEach((x) => x.setAttribute('aria-checked', x === b));
    pintarResumen();
  });

  // Abrir elementos de listas con toque o teclado
  const alActivar = (sel, fn) => {
    const h = (e) => { const el = e.target.closest(sel); if (el && !e.target.closest('button.mini')) fn(el); };
    document.addEventListener('click', h);
    document.addEventListener('keydown', (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target.matches?.(sel)) { e.preventDefault(); h(e); } });
  };
  alActivar('#lista-productos [data-codigo]', async (el) => abrirDetalle(await obtener('productos', el.dataset.codigo)));
  alActivar('#lista-clientes [data-cliente]', (el) => abrirCliente(+el.dataset.cliente));
  alActivar('#r-ventas [data-venta]', (el) => abrirVenta(+el.dataset.venta));

  $('#form-producto').addEventListener('submit', (e) => guardarFormulario(e, false));
  const fp = $('#form-producto');
  fp.costo.addEventListener('input', () => { costoTocado = true; recalcular(); });
  fp.precio.addEventListener('input', () => { precioTocado = true; recalcular(); });
  fp.nombre.addEventListener('input', recalcular);
  fp.categoria.addEventListener('input', recalcular);
  fp.unidad.forEach((r) => r.addEventListener('change', recalcular));
  for (const c of [fp.costo, fp.precio]) c.addEventListener('focus', () => c.select()); // al tocar, se reemplaza lo sugerido
  $('#usar-precio').addEventListener('click', (e) => { fp.precio.value = num(e.currentTarget.value).toFixed(2); precioTocado = true; recalcular(); });
  $('#foto-archivo').addEventListener('change', (e) => { const a = e.target.files[0]; if (a) cambiarFoto(a); e.target.value = ''; });
  $('#ficha').addEventListener('cancel', (e) => { e.preventDefault(); cancelarFicha(); });
  $('#video').addEventListener('click', enfocar);
  $('#escaneados').addEventListener('click', (e) => { const b = e.target.closest('[data-deshacer]'); if (b) deshacerRecepcion(b.dataset.deshacer); });
  $('#margen').addEventListener('change', (e) => guardarAjuste('margen', e.target.value.trim() === '' ? null : Math.max(0, num(e.target.value))));
  $('#form-cliente').addEventListener('submit', guardarCliente);
  $('#form-gasto').addEventListener('submit', guardarGasto);
  $('#form-manual').addEventListener('submit', (e) => {
    e.preventDefault();
    const c = $('#codigo-manual').value.trim();
    $('#codigo-manual').value = '';
    aceptado = { codigo: '', t: 0 };
    if (c) alLeer(c);
  });
  $('#escaner').addEventListener('cancel', (e) => { e.preventDefault(); cerrarEscaner(); });
  $$('[data-paso]').forEach((b) => b.addEventListener('click', () => {
    const i = $('#detalle-cant');
    const paso = detalleActual?.unidad === 'kg' ? 0.5 : 1;
    i.value = Math.max(paso, redondear3(num(i.value) + +b.dataset.paso * paso));
  }));
  $('#archivo-restaurar').addEventListener('change', (e) => { const f = e.target.files[0]; if (f) restaurar(f); e.target.value = ''; });
  $('#caja-inicial').addEventListener('change', () => { localStorage.setItem('caja-' + hoyLocal(), num($('#caja-inicial').value)); pintarResumen(); });
  $('#letra-grande').addEventListener('change', (e) => { guardarAjuste('letraGrande', e.target.checked); aplicarAjustes(); });
  $('#sonido').addEventListener('change', (e) => guardarAjuste('sonido', e.target.checked));
  $('#nombre-bodega').addEventListener('change', (e) => guardarAjuste('nombre', e.target.value.trim()));
  addEventListener('afterprint', () => { $('#zona-impresion').innerHTML = ''; });

  const red = () => { $('#estado-red').hidden = navigator.onLine; };
  addEventListener('online', red); addEventListener('offline', red); red();
}

// ---------- Inicio ----------
(async function iniciar() {
  db = await abrirDB();
  aplicarAjustes();
  eventos();
  prepararInstalacion();
  pintarCarrito();
  navigator.storage?.persist?.();
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    // Cuando llega una versión nueva, la app se recarga sola una vez.
    const habiaControl = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (habiaControl && !sessionStorage.getItem('recargada')) { sessionStorage.setItem('recargada', '1'); location.reload(); } });
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then((r) => r.update()).catch(() => {});
  }
  $('#version-app').textContent = VERSION_APP;
  window.__bodega = { obtenerTodos, obtener, guardarProducto, registrarVenta, alLeer, deudas, digitoControlOk, precioSugerido, estado: () => ({ lector: lector?.tipo, tiempos: [...tiempos], carrito: carrito.map((i) => [i.nombre, i.cant]), recepcion: { ...recepcion } }) }; // para pruebas
})();
