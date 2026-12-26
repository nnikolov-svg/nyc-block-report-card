// Builds data/baseline.json: N random tax lots per borough (PLUTO), each measured with exactly the same code and windows as a user's block.
// Usage: node build_baseline.mjs [--n 100] [--boro BK]   (re-run monthly; ~10 min for 5 × 100)
import fs from 'node:fs';
import { SOURCES, sodaUrl, getJSON, setConcurrency, currentWindows, m311, mCrime, mTrees, mFood, mSubway, loadStations } from './core.mjs';

const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const N = +arg('--n', 100);
const ONLY = arg('--boro', null);
const OUT = new URL('./data/baseline.json', import.meta.url).pathname;
setConcurrency(3);

// deterministic PRNG so a rebuild with the same windows picks the same lots
let seed = 20260922;
const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };

const W = await currentWindows();
console.log('windows', JSON.stringify(W));
const ST = await loadStations();
// the page loads station locations from this static file instead of querying data.ny.gov on every report
fs.writeFileSync(new URL('./data/stations.json', import.meta.url).pathname, JSON.stringify({ built: new Date().toISOString(), source: SOURCES.subway.id, stations: ST.map(x => ({ ...x, pts: x.pts.map(p => [+p[0].toFixed(6), +p[1].toFixed(6)]) })) }));
const prev = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : null;
const out = { built: new Date().toISOString(), radiusM: 150, sampleSource: SOURCES.pluto.id, windows: W, boroughs: (ONLY && prev) ? prev.boroughs : {} };

for (const boro of ['MN', 'BK', 'BX', 'QN', 'SI']) {
  if (ONLY && boro !== ONLY) continue;
  const [c] = await getJSON(sodaUrl(SOURCES.pluto, { $select: 'count(*) AS n', $where: `borough='${boro}' AND latitude IS NOT NULL` }));
  const total = +c.n;
  const offsets = new Set(); while (offsets.size < N) offsets.add(Math.floor(rand() * total));
  const lots = await Promise.all([...offsets].map(o => getJSON(sodaUrl(SOURCES.pluto, {
    $select: 'bbl, latitude, longitude', $where: `borough='${boro}' AND latitude IS NOT NULL`, $order: 'bbl', $offset: String(o), $limit: '1',
  })).then(r => r[0])));
  const samples = []; let done = 0, failed = 0;
  await Promise.all(lots.map(async lot => {
    const lat = +lot.latitude, lon = +lot.longitude;
    try {
      const [a, cr, t, f, s] = await Promise.all([m311(lat, lon, W.s311), mCrime(lat, lon, W.nypd), mTrees(lat, lon), mFood(lat, lon), mSubway(lat, lon)]);
      samples.push({ bbl: String(Math.round(+lot.bbl)), lat: +lat.toFixed(5), lon: +lon.toFixed(5), rats: a.rats, noise: a.noise, crime: cr.total, trees: t.trees, foodN: f.graded, foodShareA: f.shareA === null ? null : +f.shareA.toFixed(4), subwayM: Math.round(s.nearestM) });
    } catch (e) { failed++; console.log(boro, 'lot failed', lot.bbl, e.message); }
    if (++done % 20 === 0) console.log(boro, done, '/', lots.length);
  }));
  samples.sort((a, b) => a.bbl.localeCompare(b.bbl));
  out.boroughs[boro] = { lotsInBorough: total, n: samples.length, failed, samples };
  console.log(boro, 'done', samples.length, 'ok,', failed, 'failed');
}
fs.mkdirSync(new URL('./data/', import.meta.url).pathname, { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(out));
console.log('wrote', OUT);
