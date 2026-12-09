// iPad touch diagnostic only. This is NOT part of the application and must not be merged.
//
// Why: on iPad, touches that start on the EPUB chapter never reach the parent's listeners, while
// touches just outside the frame do. This page isolates that boundary:
//   - no sandbox / sandbox allow-same-origin / allow-scripts
//   - parent-attached listeners on contentDocument
//   - a bridge script inside the frame (postMessage)
//   - CSP nonce bridge
//   - touch-action auto / pan-x pan-y / none
//
// Run from spike/app:
//   node test/manual/ipad-touch-diagnostic.mjs
//
// Then open the printed http://<LAN-IP>:3010/ URL on the iPad. Touch/drag only the text inside
// each frame. The page logs which side (parent or iframe) saw which event.

import http from 'node:http';
import os from 'node:os';

const PORT = Number(process.env.PORT || 3010);
const NONCE = 'ipad-touch-diag-nonce';

const variants = [
  { id: 'no-sandbox-auto', label: 'no sandbox · auto', sandbox: null, touch: 'auto', scripts: false, csp: false },
  { id: 'same-origin-auto', label: 'sandbox allow-same-origin · auto', sandbox: 'allow-same-origin', touch: 'auto', scripts: false, csp: false },
  { id: 'same-origin-pan', label: 'sandbox allow-same-origin · pan-x pan-y', sandbox: 'allow-same-origin', touch: 'pan-x pan-y', scripts: false, csp: false },
  { id: 'same-origin-none', label: 'sandbox allow-same-origin · none', sandbox: 'allow-same-origin', touch: 'none', scripts: false, csp: false },
  { id: 'scripts-auto', label: 'sandbox allow-same-origin allow-scripts · auto · bridge', sandbox: 'allow-same-origin allow-scripts', touch: 'auto', scripts: true, csp: false },
  { id: 'scripts-pan', label: 'sandbox allow-same-origin allow-scripts · pan-x pan-y · bridge', sandbox: 'allow-same-origin allow-scripts', touch: 'pan-x pan-y', scripts: true, csp: false },
  { id: 'scripts-csp', label: 'sandbox allow-same-origin allow-scripts · auto · CSP nonce bridge', sandbox: 'allow-same-origin allow-scripts', touch: 'auto', scripts: true, csp: 'nonce' },
  { id: 'scripts-csp-parent', label: 'sandbox allow-same-origin allow-scripts · CSP script-src none · only parent listeners', sandbox: 'allow-same-origin allow-scripts', touch: 'auto', scripts: false, csp: 'none' },
];

const page = `<!doctype html>
<html lang="tr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>iPad EPUB touch diagnostic</title>
<style>
  :root { color-scheme: light; }
  body { margin: 0; padding: 12px; font: 13px/1.35 system-ui, sans-serif; background: #f4f1e8; color: #201d16; }
  h1 { font-size: 17px; margin: 0 0 4px; }
  p { margin: 0 0 10px; }
  .case { margin: 10px 0 14px; }
  .case h2 { font-size: 12px; margin: 0 0 4px; font-weight: 700; }
  iframe { display: block; width: 100%; height: 130px; border: 1px solid #8b806b; background: #fff; }
  pre { position: sticky; bottom: 0; max-height: 38vh; overflow: auto; margin: 12px 0 0; padding: 8px;
        background: #16130e; color: #b9ffb9; font: 10px/1.3 ui-monospace, monospace; white-space: pre-wrap; }
  button { font: inherit; padding: 6px 10px; margin: 0 0 8px; }
</style>
</head>
<body>
<h1>iPad EPUB touch diagnostic</h1>
<p>Her çerçevede yalnız <strong>metnin üzerine</strong> tek parmakla dokun/sürükle; sonra iki parmak dene.
Aşağıdaki kutuda parent ve iframe tarafının gördüğü olaylar yazılır.</p>
<button id="clear" type="button">Logu temizle</button>
<div id="frames"></div>
<pre id="log" aria-live="polite"></pre>
<script>
(() => {
  const variants = ${JSON.stringify(variants)};
  const logEl = document.getElementById('log');
  const lines = [];
  const say = (text) => {
    lines.push(new Date().toISOString().slice(11, 19) + ' ' + text);
    if (lines.length > 120) lines.shift();
    logEl.textContent = lines.join('\\n');
  };
  const frameContent = (v) => {
    const csp = v.csp
      ? '<meta http-equiv="Content-Security-Policy" content="default-src \\'none\\'; style-src \\'unsafe-inline\\'; script-src ' +
        (v.csp === 'none' ? "\\'none\\'" : "\\'nonce-${NONCE}\\\'") + ';">'
      : '';
    const bridge = v.scripts
      ? '<script nonce="${NONCE}">' +
        'for (const type of ["touchstart","touchmove","touchend","touchcancel","pointerdown","pointermove","gesturestart","gesturechange"]) {' +
        '  document.addEventListener(type, (event) => {' +
        '    parent.postMessage({ kind: "frame", type, touches: event.touches ? event.touches.length : -1, cancelable: event.cancelable, target: event.target && event.target.tagName }, "*");' +
        '  }, { passive: true, capture: true });' +
        '}' +
        '</' + 'script>'
      : '';
    return '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1">' +
      '<style>html,body{touch-action:\${v.touch};margin:0;padding:0;background:#fff;color:#222;font:16px/1.4 system-ui,sans-serif}' +
      'p{margin:0;padding:14px;min-height:100px}</style>' + csp + '</head>' +
      '<body><p>Bu metnin üzerine dokun. <b>\${v.id}</b></p>' + bridge + '</body></html>';
  };
  const attachParent = (frame, v) => {
    try {
      const doc = frame.contentDocument;
      if (!doc) { say(v.id + ' parent: contentDocument NULL'); return; }
      for (const type of ['touchstart', 'touchmove', 'touchend', 'touchcancel', 'pointerdown', 'pointermove', 'gesturestart', 'gesturechange']) {
        doc.addEventListener(type, (event) => {
          say(v.id + ' parent: ' + type + ' touches=' + (event.touches ? event.touches.length : '-') +
            ' cancelable=' + event.cancelable + ' target=' + (event.target && event.target.tagName));
        }, { passive: true, capture: true });
      }
      say(v.id + ' parent listeners attached');
    } catch (error) {
      say(v.id + ' parent: attach failed: ' + error);
    }
  };
  for (const v of variants) {
    const section = document.createElement('section');
    section.className = 'case';
    const h = document.createElement('h2');
    h.textContent = v.label;
    section.appendChild(h);
    const frame = document.createElement('iframe');
    if (v.sandbox) frame.setAttribute('sandbox', v.sandbox);
    frame.title = v.label;
    frame.srcdoc = frameContent(v);
    frame.addEventListener('load', () => attachParent(frame, v));
    section.appendChild(frame);
    document.getElementById('frames').appendChild(section);
  }
  document.addEventListener('touchstart', (event) => {
    say('page parent: touchstart target=' + (event.target && event.target.tagName) + ' touches=' + (event.touches ? event.touches.length : '-'));
  }, { passive: true, capture: true });
  window.addEventListener('message', (event) => {
    const data = event.data || {};
    if (data.kind !== 'frame') return;
    say('POST ' + data.type + ' touches=' + data.touches + ' cancelable=' + data.cancelable + ' target=' + data.target);
  });
  document.getElementById('clear').addEventListener('click', () => { lines.length = 0; logEl.textContent = ''; });
  say('ready');
})();
</script>
</body>
</html>`;

const server = http.createServer((req, res) => {
  if (req.url === '/' || req.url === '/index.html') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(page);
    return;
  }
  res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
  res.end('not found');
});

server.listen(PORT, '0.0.0.0', () => {
  const addresses = Object.values(os.networkInterfaces()).flat()
    .filter((item) => item && item.family === 'IPv4' && !item.internal)
    .map((item) => item.address);
  console.log(`iPad touch diagnostic listening on port ${PORT}`);
  console.log(`Open on the iPad: http://${addresses[0] || '<PC-IP>'}:${PORT}/`);
  if (addresses.length > 1) console.log('Other addresses:', addresses.join(', '));
});
