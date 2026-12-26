// Adds foodSamples to data/baseline.json: 100 random graded restaurants per borough, each measured with mFood (share of A grades within 150 m).
// Usage: node build_food_baseline.mjs [--n 100]   (run after build_baseline.mjs)
import fs from 'node:fs';
import { SOURCES, sodaUrl, getJSON, setConcurrency, mFood } from './core.mjs';
const N = +(process.argv[process.argv.indexOf('--n') + 1] || 100) || 100;
const OUT = new URL('./data/baseline.json', import.meta.url).pathname;
const base = JSON.parse(fs.readFileSync(OUT, 'utf8'));
setConcurrency(3);
let seed = 922;
const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
const BORO = { MN: 'Manhattan', BK: 'Brooklyn', BX: 'Bronx', QN: 'Queens', SI: 'Staten Island' };
for (const [code, name] of Object.entries(BORO)) {
  // one row per restaurant (CAMIS) that has a letter grade, so every restaurant has the same chance
  const all = await getJSON(sodaUrl(SOURCES.food, { $select: 'camis, max(latitude) AS la, max(longitude) AS lo', $where: `boro='${name}' AND grade IN ('A','B','C') AND latitude IS NOT NULL AND latitude != 0`, $group: 'camis', $limit: '50000' }));
  const pts = all.filter(r => +r.la && +r.lo);
  const pick = new Set(); while (pick.size < Math.min(N, pts.length)) pick.add(Math.floor(rand() * pts.length));
  const samples = [];
  await Promise.all([...pick].map(async i => {
    const r = pts[i];
    try { const f = await mFood(+r.la, +r.lo); samples.push({ camis: r.camis, lat: +(+r.la).toFixed(5), lon: +(+r.lo).toFixed(5), foodN: f.graded, foodShareA: f.shareA === null ? null : +f.shareA.toFixed(4) }); }
    catch (e) { console.log(code, 'failed', r.camis, e.message); }
  }));
  samples.sort((a, b) => a.camis.localeCompare(b.camis));
  base.boroughs[code].foodSamples = samples;
  base.boroughs[code].restaurantsInBorough = pts.length;
  console.log(code, pts.length, 'graded restaurants,', samples.length, 'sampled,', samples.filter(s => s.foodN >= 3).length, 'with 3+ nearby');
}
base.foodBuilt = new Date().toISOString();
fs.writeFileSync(OUT, JSON.stringify(base));
