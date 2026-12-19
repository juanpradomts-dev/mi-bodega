// Correr con: node --test pruebas/precio.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../precio.js');

const prod = (codigo, nombre, precio, extra = {}) => ({ codigo, nombre, precio, costo: 0, unidad: 'u', categoria: 'Lácteos', ...extra });
const GLORIA = prod('7751271021975', 'Leche evaporada Gloria 400 g', 4.5, { costo: 3.9 });
const nuevo = (nombre, extra = {}) => ({ codigo: '7751271000116', nombre, categoria: 'Lácteos', unidad: 'u', ...extra });

test('tamaño escrito o dictado', () => {
  assert.deepEqual(P.tamano('Gaseosa 2,5L'), { tipo: 'ml', valor: 2500 });
  assert.deepEqual(P.tamano('Yogurt Gloria fresa un litro'), { tipo: 'ml', valor: 1000 });
  assert.deepEqual(P.tamano('Arroz medio kilo'), { tipo: 'g', valor: 500 });
  assert.deepEqual(P.tamano('Aceite 900ml'), { tipo: 'ml', valor: 900 });
  assert.equal(P.tamano('Galleta Casino'), null);
});
test('paquetes', () => {
  assert.equal(P.unidadesPaquete('Pilsen six pack 355 ml'), 6);
  assert.equal(P.unidadesPaquete('Papel Elite x 4'), 4);
  assert.equal(P.unidadesPaquete('Fideos Don Vittorio x 400 g'), 1);
  assert.equal(P.unidadesPaquete('Fideos x 2.5 kg'), 1);
});
test('parecido: misma empresa, dos palabras y tamaño similar', () => {
  assert.equal(P.buscarParecido(nuevo('Leche Gloria light 390 g'), [GLORIA]), GLORIA);
});
test('parecido: no confunde otra cosa de la misma empresa', () => {
  assert.equal(P.buscarParecido(nuevo('Yogurt Gloria 400 g'), [GLORIA]), null);
  assert.equal(P.buscarParecido(nuevo('Leche Gloria 1 kg'), [GLORIA]), null);
  assert.equal(P.buscarParecido(nuevo('Leche Gloria pack 6 400 g'), [GLORIA]), null);
  assert.equal(P.buscarParecido(nuevo('Leche Gloria'), [GLORIA]), null);
  assert.equal(P.buscarParecido(nuevo('Leche Gloria 400 g', { unidad: 'kg' }), [GLORIA]), null);
  assert.equal(P.buscarParecido(nuevo('Leche Gloria 400 g', { categoria: 'Golosinas' }), [GLORIA]), null);
});
test('parecido: otra empresa solo si se conoce la marca', () => {
  const otro = { codigo: '5449000000996', nombre: 'Leche evaporada Gloria 400 g', categoria: 'Lácteos', unidad: 'u' };
  assert.equal(P.buscarParecido(otro, [GLORIA]), null);
  assert.equal(P.buscarParecido({ ...otro, marca: 'Gloria' }, [GLORIA]), GLORIA);
});
test('último precio: el más reciente de ese código, con precio', () => {
  const m = [
    { codigo: 'A', precio: 2, costo: 1.5, fecha: '2026-12-01', nombre: 'x' },
    { codigo: 'A', precio: 2.5, costo: 2, fecha: '2026-12-10', nombre: 'x', costoEstimado: true },
    { codigo: 'A', cantidad: 1, fecha: '2026-12-11', nombre: 'x' }, // anulación, sin precio
    { codigo: 'B', precio: 9, fecha: '2026-12-12', nombre: 'y' },
  ];
  assert.deepEqual(P.ultimoPrecio('A', m), { precio: 2.5, costo: 2, costoEstimado: true, nombre: 'x', fecha: '2026-12-10', categoria: '', proveedor: '' });
  assert.equal(P.ultimoPrecio('C', m), null);
});
test('margen: fijo, propio y típico', () => {
  const ps = [[12, 10], [13, 10], [18, 10]].map(([precio, costo], i) => prod('c' + i, 'n', precio, { costo }));
  assert.deepEqual(P.margenDe('Lácteos', ps, 0), { valor: 0, origen: 'fijo' });
  assert.deepEqual(P.margenDe('Lácteos', ps), { valor: 30, origen: 'propio' });
  assert.deepEqual(P.margenDe('Lácteos', ps.slice(0, 2)), { valor: 15, origen: 'tipico' });
  ps[0].costoEstimado = true; // lo estimado no enseña margen
  assert.equal(P.margenDe('Lácteos', ps).origen, 'tipico');
});
test('orden de las fuentes', () => {
  const historial = { precio: 5, costo: 0, costoEstimado: false };
  assert.equal(P.sugerir({ historial, parecido: GLORIA, costoReal: 3, margen: 25 }).precio, 5);
  assert.deepEqual(P.sugerir({ historial, margen: 25 }), { origen: 'historial', precio: 5, costo: 4, costoEstimado: true });
  assert.deepEqual(P.sugerir({ parecido: GLORIA, costoReal: 3, margen: 25 }), { origen: 'parecido', precio: 4.5, costo: 3.9, costoEstimado: true });
  assert.deepEqual(P.sugerir({ costoReal: 3, margen: 25 }), { origen: 'costo', precio: 3.8, costo: 3, costoEstimado: false });
  assert.equal(P.sugerir({ margen: 25 }).precio, null);
});
test('redondeo a 10 céntimos hacia arriba', () => {
  assert.equal(P.precioDesdeCosto(2, 15), 2.3);
  assert.equal(P.precioDesdeCosto(1.01, 15), 1.2);
});
test('nombre sin repetir marca ni tamaño', () => {
  assert.equal(P.armarNombre('Gaseosa 2.5 coca cola', 'Coca-Cola', '2,5L'), 'Gaseosa 2,5L coca cola');
  assert.equal(P.armarNombre('Leche evaporada Gloria', 'Gloria', '400g'), 'Leche evaporada Gloria 400g');
  assert.equal(P.armarNombre('Galletas', 'Field', '216 g (9 galletas x 24 g)'), 'Galletas Field 216 g');
  assert.equal(P.armarNombre('Aceite Primor 900 ml', 'Primor', '900 ml'), 'Aceite Primor 900 ml');
  assert.equal(P.armarNombre('', 'Gloria', ''), 'Gloria');
});
