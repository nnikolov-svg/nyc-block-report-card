// Renders share cards (1080×1350 story + 1200×630 OG) and page screenshots through a headless Chrome.
// Needs: node serve.mjs running, `npm install puppeteer-core`, and a headless Chrome with --remote-debugging-port (default 9344):
//   "<path to Chrome>" --headless=new --remote-debugging-port=9344 --user-data-dir=/tmp/block-card-chrome
// Usage: node render_card.mjs "123 Bedford Ave, Brooklyn" ["350 5th Ave, Manhattan" ...] [--shots]
// Opens its own pages only.
import fs from 'node:fs';
import puppeteer from 'puppeteer-core';

const PORT = process.env.CDP_PORT || '9344';
const BASE = process.env.BASE || 'http://localhost:8765/block/';
const OUT = new URL('./cards/', import.meta.url).pathname;
const SHOTS = new URL('./screenshots/', import.meta.url).pathname;
fs.mkdirSync(OUT, { recursive: true }); fs.mkdirSync(SHOTS, { recursive: true });
const args = process.argv.slice(2);
const doShots = args.includes('--shots');
const addrs = args.filter(a => !a.startsWith('--'));
const slug = s => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50);

const b = await puppeteer.connect({ browserURL: `http://127.0.0.1:${PORT}` });
async function card(a, f, w, h) {
  const p = await b.newPage();
  try {
    await p.setViewport({ width: w, height: h, deviceScaleFactor: 1 });
    await p.goto(`${BASE}card.html?${new URLSearchParams({ a, f })}`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await p.waitForFunction('window.__cardReady || window.__cardError', { timeout: 90000 });
    const err = await p.evaluate('window.__cardError');
    if (err) throw new Error(err);
    const file = `${OUT}${slug(a)}_${f}.png`;
    await p.screenshot({ path: file, clip: { x: 0, y: 0, width: w, height: h } });
    const rep = await p.evaluate('window.__report');
    return { file, rep };
  } finally { await p.close(); }
}
async function shot(a, w, h, mobile) {
  const p = await b.newPage();
  try {
    await p.setViewport({ width: w, height: h, deviceScaleFactor: mobile ? 2 : 1, isMobile: mobile, hasTouch: mobile });
    await p.goto(`${BASE}?${new URLSearchParams({ a })}`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await p.waitForSelector('#report:not([hidden]), .status.err', { timeout: 90000 });
    await p.evaluate(() => document.fonts.ready);
    const file = `${SHOTS}${slug(a)}_${w}.png`;
    await p.screenshot({ path: file, fullPage: true });
    await p.evaluate(() => document.getElementById('report').scrollIntoView());
    await p.screenshot({ path: file.replace('.png', '_view.png') }); // what a phone sees first after the report loads
    return file;
  } finally { await p.close(); }
}
for (const a of addrs) {
  const s = await card(a, 'story', 1080, 1350);
  const o = await card(a, 'og', 1200, 630);
  fs.writeFileSync(`${OUT}${slug(a)}.json`, JSON.stringify(s.rep, null, 1));
  console.log(a, '→', s.file, o.file);
  console.log('  ', s.rep.cats.map(c => `${c.key}=${c.value === null ? 'n/a' : (typeof c.value === 'number' ? +c.value.toFixed(3) : c.value)}:${c.score ?? 'n/a'}`).join(' '), 'overall', s.rep.overall);
  if (doShots) console.log('  shots', await shot(a, 1366, 900, false), await shot(a, 390, 844, true));
}
b.disconnect();
