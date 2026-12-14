// Lee códigos en segundo plano para que la cámara no se trabe (ZXing-C++ en WebAssembly).
importScripts('vendor/barcode-detector-3.2.6.js');
const api = self.BarcodeDetectionAPI;
api.prepareZXingModule({
  overrides: { locateFile: (path, prefix) => (path.endsWith('.wasm') ? new URL('vendor/' + path, self.location.href).href : prefix + path) },
});
let detector = null;

self.onmessage = async (e) => {
  const { id, imagen, formatos } = e.data;
  try {
    detector ||= new api.BarcodeDetector({ formats: formatos });
    const r = await detector.detect(imagen);
    self.postMessage({ id, codigos: r.map((x) => ({ valor: x.rawValue, formato: x.format })) });
  } catch (err) {
    self.postMessage({ id, error: String(err) });
  }
};
