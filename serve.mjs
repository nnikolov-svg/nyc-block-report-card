// Tiny static server for the local prototype: node serve.mjs [port]  → http://localhost:8765/block/?a=...
// /block/ maps to index.html so the URL pattern matches the planned live path.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
const ROOT = path.dirname(new URL(import.meta.url).pathname);
const PORT = +(process.argv[2] || 8765);
const TYPES = { '.html': 'text/html; charset=utf-8', '.mjs': 'text/javascript', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };
http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p === '/' || p === '/block' || p === '/block/') p = '/index.html';
  if (p.startsWith('/block/')) p = p.slice(6);
  const f = path.join(ROOT, path.normalize(p));
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end('not found'); }
  if (p === '/index.html') { // inject the shared markup fragment (the theme template includes the same file)
    res.writeHead(200, { 'Content-Type': TYPES['.html'], 'Cache-Control': 'no-store' });
    return res.end(fs.readFileSync(f, 'utf8').replace('<!--MARKUP-->', fs.readFileSync(path.join(ROOT, 'markup.html'), 'utf8')));
  }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
  fs.createReadStream(f).pipe(res);
}).listen(PORT, () => console.log(`Block Report Card: http://localhost:${PORT}/block/`));
