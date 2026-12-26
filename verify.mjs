// Independent cross-check of the tool's numbers. For each address it re-counts with a DIFFERENT method:
// raw rows in a lat/lon bounding box from Socrata, then distance ≤ 150 m computed here (not within_circle), and compares
// with what core.mjs (within_circle aggregates) returns. Usage: node verify.mjs "addr1" "addr2" ...
import fs from 'node:fs';
import { geocode, m311, mCrime, mTrees, mFood, distM, RADIUS_M } from './core.mjs';
const base = JSON.parse(fs.readFileSync(new URL('./data/baseline.json', import.meta.url), 'utf8'));
const W = base.windows;
const bbox = (lat, lon, latC = 'latitude', lonC = 'longitude') => {
  const dLat = 200 / 111320, dLon = 200 / (111320 * Math.cos(lat * Math.PI / 180));
  return `${latC} between ${lat - dLat} and ${lat + dLat} AND ${lonC} between ${lon - dLon} and ${lon + dLon}`;
};
async function rows(host, id, where, select) {
  const u = `https://${host}/resource/${id}.json?` + new URLSearchParams({ $select: select, $where: where, $limit: '50000' });
  const r = await fetch(u); if (!r.ok) throw new Error(id + ' HTTP ' + r.status); return r.json();
}
const within = (lat, lon, rs, la = 'latitude', lo = 'longitude') => rs.filter(r => r[la] && r[lo] && distM(lat, lon, +r[la], +r[lo]) <= RADIUS_M);
const H = 'data.cityofnewyork.us';
const out = [];
for (const a of process.argv.slice(2)) {
  const g = await geocode(a);
  const [s, c, t, f] = [await m311(g.lat, g.lon, W.s311), await mCrime(g.lat, g.lon, W.nypd), await mTrees(g.lat, g.lon), await mFood(g.lat, g.lon)];
  const r311 = await rows(H, 'erm2-nwe9', `${bbox(g.lat, g.lon)} AND created_date >= '${W.s311.start}' AND created_date < '${W.s311.end}' AND (complaint_type = 'Rodent' OR starts_with(complaint_type, 'Noise'))`, 'complaint_type,latitude,longitude');
  const in311 = within(g.lat, g.lon, r311);
  const rCr = await rows(H, '5uac-w243', `${bbox(g.lat, g.lon)} AND rpt_dt >= '${W.nypd.start}' AND rpt_dt < '${W.nypd.end}'`, 'cmplnt_num,latitude,longitude');
  const rTr = await rows(H, 'hn5i-inap', `within_box(location, ${g.lat + 0.0018}, ${g.lon - 0.0024}, ${g.lat - 0.0018}, ${g.lon + 0.0024}) AND tpstructure = 'Full'`, 'objectid,location');
  const trIn = rTr.filter(r => r.location && distM(g.lat, g.lon, r.location.coordinates[1], r.location.coordinates[0]) <= RADIUS_M);
  const rFd = await rows(H, '43nn-pn8j', `${bbox(g.lat, g.lon)} AND grade IN ('A','B','C')`, 'camis,grade,grade_date,latitude,longitude');
  const latest = new Map(); for (const r of within(g.lat, g.lon, rFd)) { const k = latest.get(r.camis); if (!k || r.grade_date > k.grade_date) latest.set(r.camis, r); }
  const res = {
    address: a, label: g.label, lat: g.lat, lon: g.lon,
    rats: { tool: s.rats, direct: in311.filter(r => r.complaint_type === 'Rodent').length },
    noise: { tool: s.noise, direct: in311.filter(r => r.complaint_type.startsWith('Noise')).length },
    crime: { tool: c.total, direct: within(g.lat, g.lon, rCr).length },
    trees: { tool: t.trees, direct: trIn.length },
    restaurantsA: { tool: `${f.A}/${f.graded}`, direct: `${[...latest.values()].filter(r => r.grade === 'A').length}/${latest.size}` },
  };
  out.push(res);
  console.log(`\n${a} → ${g.label} (${g.lat}, ${g.lon})`);
  for (const k of ['rats', 'noise', 'crime', 'trees', 'restaurantsA']) console.log(`  ${k.padEnd(13)} tool ${String(res[k].tool).padStart(6)} | direct ${String(res[k].direct).padStart(6)} ${String(res[k].tool) === String(res[k].direct) ? 'OK' : 'DIFF'}`);
}
fs.writeFileSync(new URL('./data/verify.json', import.meta.url), JSON.stringify({ at: new Date().toISOString(), windows: W, results: out }, null, 1));
