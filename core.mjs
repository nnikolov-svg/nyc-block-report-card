// Block Report Card: shared data + scoring code. Runs in the browser (app.js, card.js) and in Node (build_baseline.mjs, verify.mjs).
// Rule: every number shown is computed here from the official data. A failed or empty source returns null → "Not available". Nothing is estimated.

export const RADIUS_M = 150; // ≈ 500 ft circle around the address = "the block"
export const FT_PER_M = 3.28084;

export const SOURCES = {
  geo:     { name: 'NYC GeoSearch (NYC Planning Labs)', url: 'https://geosearch.planninglabs.nyc/' },
  s311:    { id: 'erm2-nwe9', name: '311 Service Requests from 2020 to Present', url: 'https://data.cityofnewyork.us/d/erm2-nwe9', host: 'data.cityofnewyork.us' },
  nypd:    { id: '5uac-w243', name: 'NYPD Complaint Data Current (Year To Date)', url: 'https://data.cityofnewyork.us/d/5uac-w243', host: 'data.cityofnewyork.us' },
  food:    { id: '43nn-pn8j', name: 'DOHMH New York City Restaurant Inspection Results', url: 'https://data.cityofnewyork.us/d/43nn-pn8j', host: 'data.cityofnewyork.us' },
  trees:   { id: 'hn5i-inap', name: 'Forestry Tree Points (NYC Parks)', url: 'https://data.cityofnewyork.us/d/hn5i-inap', host: 'data.cityofnewyork.us' },
  subway:  { id: '39hk-dx4f', name: 'MTA Subway Stations', url: 'https://data.ny.gov/d/39hk-dx4f', host: 'data.ny.gov' },
  pluto:   { id: '64uk-42ks', name: 'Primary Land Use Tax Lot Output (PLUTO)', url: 'https://data.cityofnewyork.us/d/64uk-42ks', host: 'data.cityofnewyork.us' },
};

export const BOROS = {
  Manhattan: 'MN', Brooklyn: 'BK', Bronx: 'BX', Queens: 'QN', 'Staten Island': 'SI',
};
export const BORO_NAME = { MN: 'Manhattan', BK: 'Brooklyn', BX: 'the Bronx', QN: 'Queens', SI: 'Staten Island' };
export const BORO_ADJ = { MN: 'Manhattan', BK: 'Brooklyn', BX: 'Bronx', QN: 'Queens', SI: 'Staten Island' };

// ---- fetch with a small concurrency gate + retry with backoff (Socrata throttles anonymous bursts) ----
// Every request goes through gate(): at most LIMIT in flight per page. Network errors, timeouts, HTTP 429 and 5xx are
// retried with exponential backoff + jitter; any other HTTP error fails at once. Errors that mean "the service is busy"
// carry e.busy = true so the page can say "City data is busy, try again in a minute" instead of "not available".
let active = 0; const waiting = [];
let LIMIT = 2;
export const setConcurrency = n => { LIMIT = n; };
const gate = async () => { if (active >= LIMIT) await new Promise(r => waiting.push(r)); active++; };
const release = () => { active--; const n = waiting.shift(); if (n) n(); };
const sleep = ms => new Promise(r => setTimeout(r, ms));

export async function getJSON(url, { timeout = 30000, tries = 3 } = {}) {
  let last;
  for (let i = 0; i < tries; i++) {
    if (i) await sleep(1000 * 3 ** (i - 1) + Math.random() * 700); // ~1 s, ~3 s
    await gate();
    try {
      const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), timeout);
      let r;
      try { r = await fetch(url, { signal: ctl.signal }); } finally { clearTimeout(t); }
      if (!r.ok) {
        const e = new Error('HTTP ' + r.status);
        e.busy = r.status === 429 || r.status >= 500;
        if (!e.busy) { e.final = true; throw e; }
        throw e;
      }
      return await r.json();
    } catch (e) {
      if (e.busy === undefined) e.busy = true; // network error / timeout (AbortError)
      last = e;
      if (e.final) throw e;
    } finally { release(); }
  }
  throw last;
}

export const sodaUrl = (src, params) => `https://${src.host}/resource/${src.id}.json?` + new URLSearchParams(params).toString();
const soda = (src, params) => getJSON(sodaUrl(src, params));
const num = v => { const n = Number(v); return Number.isFinite(n) ? n : null; };

// ---- geometry ----
export function distM(lat1, lon1, lat2, lon2) {
  const R = 6371008.8, r = Math.PI / 180;
  const a = Math.sin((lat2 - lat1) * r / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin((lon2 - lon1) * r / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}
const circle = (col, lat, lon) => `within_circle(${col},${lat},${lon},${RADIUS_M})`;

// ---- geocoding (keyless, CORS open) ----
// GeoSearch never says "no match": it returns the closest address it has, with confidence 0.8 for good and bad matches
// alike. So we compare what the user typed (Pelias parsed_text) with each candidate ourselves; see matchAddress().
const candOf = f => {
  const p = f.properties, [lon, lat] = f.geometry.coordinates;
  const boro = BOROS[p.borough];
  if (!boro) return null;
  return { lat, lon, label: p.name || p.label, housenumber: p.housenumber || '', street: p.street || '', borough: p.borough, boro, neighborhood: p.neighbourhood || '', zip: p.postalcode || '', bbl: p.addendum?.pad?.bbl || '' };
};
export async function geosearch(text, size = 5) {
  const j = await getJSON('https://geosearch.planninglabs.nyc/v2/search?' + new URLSearchParams({ text, size: String(size) }), { timeout: 15000 });
  return { parsed: j?.geocoding?.query?.parsed_text || {}, cands: (j?.features || []).map(candOf).filter(Boolean) };
}
export async function geocode(text) { // first candidate, no match check (card renderer / Node scripts)
  const { cands } = await geosearch(text, 1);
  return cands[0] || null;
}
export async function suggest(text) {
  const j = await getJSON('https://geosearch.planninglabs.nyc/v2/autocomplete?' + new URLSearchParams({ text }), { timeout: 8000, tries: 1 });
  return (j?.features || []).slice(0, 6).map(f => f.properties.label);
}

// Did GeoSearch match what the user typed?  "150 Forest Ave" → "150 Forest Road" is NOT a match.
const ABBR = { ave: 'avenue', av: 'avenue', avn: 'avenue', st: 'street', str: 'street', rd: 'road', blvd: 'boulevard', pl: 'place', dr: 'drive', ln: 'lane', ct: 'court', pkwy: 'parkway', ter: 'terrace', terr: 'terrace', hwy: 'highway', sq: 'square', e: 'east', w: 'west', n: 'north', s: 'south', fifth: '5', first: '1', second: '2', third: '3', fourth: '4', sixth: '6', seventh: '7', eighth: '8', ninth: '9', tenth: '10', eleventh: '11', twelfth: '12' };
export const normStreet = s => String(s || '').toLowerCase().replace(/\b(\d+)(st|nd|rd|th)\b/g, '$1').replace(/[^a-z0-9 -]/g, ' ').split(/\s+/).filter(Boolean).map(w => ABBR[w] || w).filter((w, i) => !(i === 0 && w === 'the')).join(' ');
const normHouse = s => String(s || '').toLowerCase().replace(/\s+/g, '');
const BORO_WORDS = [[/\bbrooklyn\b/, 'BK'], [/\b(the )?bronx\b/, 'BX'], [/\bqueens\b/, 'QN'], [/\bstaten island\b/, 'SI'], [/\bmanhattan\b/, 'MN']];
const NYC_WORDS = /\b(new york|nyc|ny|manhattan|brooklyn|bronx|queens|staten island)\b/;
const NYC_ZIP = /^(10[0-4]|11[0-4]|116)\d\d$/;
export const shortLabel = c => `${titleCase(c.label)}, ${c.borough}`;
// → { kind: 'ok', geo, others }  confident match (others = the same address in other boroughs when no borough was typed)
//   { kind: 'suggest', alts }     not a confident match: offer "Did you mean …?" (up to 3)
//   { kind: 'nonnyc' }            the input names a place outside NYC
//   { kind: 'nostreet' }          no house number / street to match (e.g. a ZIP code alone)
//   { kind: 'none' }              nothing found in the five boroughs
export function matchAddress(input, { parsed, cands }) {
  const P = parsed || {};
  const where = [P.locality, P.admin, P.region, P.county].filter(Boolean).join(' ').toLowerCase();
  const region = String(P.region || '').toLowerCase();
  if (region && !/^(ny|n\.y\.|new york)$/.test(region)) return { kind: 'nonnyc' };
  if (P.postcode && !NYC_ZIP.test(String(P.postcode).trim())) return { kind: 'nonnyc' };
  const loc = String(P.locality || '').toLowerCase().trim();
  if (loc && !NYC_WORDS.test(loc) && !cands.some(c => [c.neighborhood, c.borough].some(x => x && x.toLowerCase() === loc))) {
    // a named place that is neither NYC nor the neighborhood of any candidate (e.g. "Boston", "Jersey City")
    return { kind: 'nonnyc' };
  }
  if (!P.street && !P.housenumber) return cands.length ? { kind: 'nostreet' } : { kind: 'none' };
  if (!cands.length) return { kind: 'none' };
  // "New York, NY" is the postal name for Manhattan; "New York City" is not a borough
  const typedBoro = (BORO_WORDS.find(([re]) => re.test(where)) || [])[1] || (loc === 'new york' ? 'MN' : null);
  const st = normStreet(P.street), hn = normHouse(P.housenumber);
  const same = c => (!st || normStreet(c.street || c.label) === st) && (!hn || normHouse(c.housenumber) === hn);
  const exact = cands.filter(same);
  const inBoro = typedBoro ? exact.filter(c => c.boro === typedBoro) : exact;
  if (inBoro.length) {
    const geo = inBoro[0];
    const others = typedBoro ? [] : exact.filter(c => c.boro !== geo.boro).filter((c, i, a) => a.findIndex(x => x.boro === c.boro) === i).slice(0, 2);
    return { kind: 'ok', geo, others };
  }
  // not confident: GeoSearch's own order, candidates outside the typed borough last, unique labels, max 3
  const rank = c => (typedBoro && c.boro !== typedBoro ? 1 : 0);
  const seen = new Set();
  const alts = cands.map((c, i) => [c, rank(c), i]).sort((a, b) => a[1] - b[1] || a[2] - b[2]).map(x => x[0])
    .filter(c => { const k = shortLabel(c); if (seen.has(k)) return false; seen.add(k); return true; }).slice(0, 3);
  return { kind: 'suggest', alts };
}

// ---- windows (fixed by the baseline so the block and the borough sample are measured over the same dates) ----
export async function currentWindows() {
  const [m311] = await soda(SOURCES.s311, { $select: 'max(created_date) AS m' });
  const [mNypd] = await soda(SOURCES.nypd, { $select: 'max(rpt_dt) AS m' });
  const [mFood] = await soda(SOURCES.food, { $select: 'max(inspection_date) AS m' });
  const end311 = m311.m.slice(0, 10);                      // exclusive: only full days
  const e = new Date(end311 + 'T00:00:00Z'); e.setUTCFullYear(e.getUTCFullYear() - 1);
  const nypdLast = mNypd.m.slice(0, 10);                   // inclusive last report date
  const n = new Date(nypdLast + 'T00:00:00Z'); n.setUTCDate(n.getUTCDate() + 1);
  return {
    s311: { start: e.toISOString().slice(0, 10), end: end311 },
    nypd: { start: nypdLast.slice(0, 4) + '-01-01', end: n.toISOString().slice(0, 10) },
    food: { asOf: mFood.m.slice(0, 10) },
  };
}

// ---- metrics for one point; each returns null on failure ----
export async function m311(lat, lon, w) {
  const rows = await soda(SOURCES.s311, {
    $select: 'complaint_type, count(unique_key) AS n',
    $where: `${circle('location', lat, lon)} AND created_date >= '${w.start}' AND created_date < '${w.end}' AND (complaint_type = 'Rodent' OR starts_with(complaint_type, 'Noise'))`,
    $group: 'complaint_type',
  });
  let rats = 0, noise = 0; const noiseTypes = {};
  for (const r of rows) {
    const n = num(r.n); if (n === null) throw new Error('bad 311 count');
    if (r.complaint_type === 'Rodent') rats += n;
    else { noise += n; noiseTypes[r.complaint_type.replace(/^Noise( - )?/, '') || 'General'] = n; }
  }
  return { rats, noise, noiseTypes };
}

export async function mCrime(lat, lon, w) {
  const rows = await soda(SOURCES.nypd, {
    $select: 'law_cat_cd, count(*) AS n',
    $where: `${circle('geocoded_column', lat, lon)} AND rpt_dt >= '${w.start}' AND rpt_dt < '${w.end}'`,
    $group: 'law_cat_cd',
  });
  const byCat = {}; let total = 0;
  for (const r of rows) { const n = num(r.n); if (n === null) throw new Error('bad nypd count'); total += n; byCat[r.law_cat_cd || 'UNKNOWN'] = n; }
  return { total, felony: byCat.FELONY || 0, misdemeanor: byCat.MISDEMEANOR || 0, violation: byCat.VIOLATION || 0 };
}

export async function mTrees(lat, lon) {
  const [r] = await soda(SOURCES.trees, { $select: 'count(*) AS n', $where: `${circle('location', lat, lon)} AND tpstructure = 'Full'` });
  const n = num(r?.n); if (n === null) throw new Error('bad tree count');
  return { trees: n };
}

// Current grade = the letter (A/B/C) with the most recent grade_date for each restaurant (CAMIS).
export async function mFood(lat, lon) {
  const rows = await soda(SOURCES.food, {
    $select: 'camis, dba, cuisine_description, grade, grade_date, latitude, longitude',
    $where: `${circle('location', lat, lon)} AND grade IN ('A','B','C') AND grade_date IS NOT NULL`,
    $limit: '20000',
  });
  const by = new Map();
  for (const r of rows) {
    const cur = by.get(r.camis);
    if (!cur || r.grade_date > cur.grade_date) by.set(r.camis, r);
  }
  const list = [...by.values()].map(r => ({
    name: r.dba, cuisine: r.cuisine_description || '', grade: r.grade, date: r.grade_date.slice(0, 10),
    dist: (num(r.latitude) && num(r.longitude)) ? distM(lat, lon, +r.latitude, +r.longitude) : null,
  }));
  const count = g => list.filter(x => x.grade === g).length;
  const graded = list.length;
  return { graded, A: count('A'), B: count('B'), C: count('C'), shareA: graded ? count('A') / graded : null, list };
}

let stationCache = null;
export const setStations = list => { if (Array.isArray(list) && list.length) stationCache = list; }; // page preloads data/stations.json (no live query)
export async function loadStations() {
  if (stationCache) return stationCache;
  const rows = await soda(SOURCES.subway, { $select: 'complex_id, stop_name, daytime_routes, gtfs_latitude, gtfs_longitude, ada', $limit: '2000' });
  // one entry per station complex (Times Sq etc. have several rows)
  const by = new Map();
  for (const r of rows) {
    const la = num(r.gtfs_latitude), lo = num(r.gtfs_longitude); if (la === null || lo === null) continue;
    const k = r.complex_id || r.stop_name;
    const c = by.get(k) || { name: r.stop_name, routes: new Set(), pts: [], ada: false };
    (r.daytime_routes || '').split(/\s+/).filter(Boolean).forEach(x => c.routes.add(x));
    c.pts.push([la, lo]); if (r.ada && r.ada !== '0') c.ada = true;
    by.set(k, c);
  }
  stationCache = [...by.values()].map(c => ({ name: c.name, routes: [...c.routes], ada: c.ada, pts: c.pts }));
  return stationCache;
}
export async function mSubway(lat, lon) {
  const st = await loadStations();
  if (!st.length) throw new Error('no stations');
  const near = st.map(s => ({ name: s.name, routes: s.routes, ada: s.ada, dist: Math.min(...s.pts.map(p => distM(lat, lon, p[0], p[1]))) }))
    .sort((a, b) => a.dist - b.dist);
  return { nearestM: near[0].dist, nearest: near.slice(0, 3) };
}

// Each metric resolves to null on failure; errors[key] = 'busy' (throttled / timed out / 5xx) or 'error'.
export async function allMetrics(lat, lon, W) {
  const errors = {};
  const safe = (k, p) => p.catch(e => { errors[k] = e?.busy ? 'busy' : 'error'; return null; });
  const [a, c, t, f, s] = await Promise.all([
    safe('s311', m311(lat, lon, W.s311)), safe('crime', mCrime(lat, lon, W.nypd)), safe('trees', mTrees(lat, lon)), safe('food', mFood(lat, lon)), safe('subway', mSubway(lat, lon)),
  ]);
  return { s311: a, crime: c, trees: t, food: f, subway: s, errors };
}

// ---- scoring ----
// Each category: the block's raw value vs. the same value at ~100 random tax lots in the same borough (baseline.json).
// "beats" = share of sampled lots the block is better than, ties counted half (mid-rank). Score = round(beats × 10), floor 1.
export const CATS = [
  { key: 'rats',    label: 'Rats',        better: 'low',  get: m => m.s311?.rats,     noun: 'rodent complaints to 311' },
  { key: 'noise',   label: 'Noise',       better: 'low',  get: m => m.s311?.noise,    noun: 'noise complaints to 311' },
  { key: 'safety',  label: 'Safety',      better: 'low',  get: m => m.crime?.total,   noun: 'crimes reported to NYPD' },
  { key: 'food',    label: 'Food grades', better: 'high', get: m => (m.food && m.food.graded >= 3) ? m.food.shareA : null, noun: 'restaurants graded A' },
  { key: 'trees',   label: 'Trees',       better: 'high', get: m => m.trees?.trees,   noun: 'trees' },
  { key: 'transit', label: 'Subway',      better: 'low',  get: m => m.subway?.nearestM, noun: 'distance to the nearest station' },
];
export const sampleValue = (s, key) => ({ rats: s.rats, noise: s.noise, safety: s.crime, food: s.foodN >= 3 ? s.foodShareA : null, trees: s.trees, transit: s.subwayM })[key];

export function scoreCat(cat, value, samples) {
  if (value === null || value === undefined) return null;
  const vals = samples.map(s => sampleValue(s, cat.key)).filter(v => v !== null && v !== undefined);
  if (vals.length < 20) return null; // too few comparable lots to say anything
  const lower = vals.filter(v => v < value).length, higher = vals.filter(v => v > value).length, equal = vals.length - lower - higher;
  const beats = (cat.better === 'low' ? higher : lower) + equal / 2;
  const g = beats / vals.length;
  return { value, n: vals.length, lower, higher, equal, pctLower: lower / vals.length, pctHigher: higher / vals.length, score: Math.max(1, Math.round(g * 10)) };
}

const pct = x => Math.floor(x * 100) + '%'; // floor: never overstate (99.5% must not read as 100%)
const of = (x, bl) => x >= 1 ? `every ${bl.replace(' blocks', ' block')} we sampled` : `${pct(x)} of ${bl}`;
// Middle of the pack (often many ties, e.g. zero rat complaints): state both sides and the tie share, all from the sample.
const mid = (lead, a, word, b, bl, sc) => {
  const same = 1 - sc.pctLower - sc.pctHigher;
  const parts = [`${lead} than ${of(a, bl)}`];
  if (Math.floor(b * 100) > 0) parts.push(`${word} than ${pct(b)}`);
  if (same >= 0.1) parts.push(`the same as ${pct(same)}`);
  return parts.join(', ');
};
export function sentence(cat, sc, boro) {
  if (!sc) return null;
  const B = BORO_NAME[boro];
  const bl = `${BORO_ADJ[boro]} blocks`;
  switch (cat.key) {
    case 'rats': case 'noise': case 'safety': {
      const what = { rats: 'rat and mouse complaints', noise: 'noise complaints', safety: 'reported crime' }[cat.key];
      if (sc.pctLower >= 0.5) return `More ${what} than ${of(sc.pctLower, bl)}`;
      if (sc.pctHigher >= 0.5) return `${cat.key === 'safety' ? 'Less' : 'Fewer'} ${what} than ${of(sc.pctHigher, bl)}`;
      return mid(`${cat.key === 'safety' ? 'Less' : 'Fewer'} ${what}`, sc.pctHigher, 'more', sc.pctLower, bl, sc);
    }
    case 'food':
      if (sc.pctLower >= 0.5) return `A higher share of A grades than ${of(sc.pctLower, `${bl} with restaurants`)}`;
      if (sc.pctHigher >= 0.5) return `A lower share of A grades than ${of(sc.pctHigher, `${bl} with restaurants`)}`;
      return mid('A higher share of A grades', sc.pctLower, 'lower', sc.pctHigher, `${bl} with restaurants`, sc);
    case 'trees':
      if (sc.pctLower >= 0.5) return `More trees than ${of(sc.pctLower, bl)}`;
      if (sc.pctHigher >= 0.5) return `Fewer trees than ${of(sc.pctHigher, bl)}`;
      return mid('More trees', sc.pctLower, 'fewer', sc.pctHigher, bl, sc);
    case 'transit':
      if (sc.pctHigher >= 0.5) return `Closer to the subway than ${of(sc.pctHigher, bl)}`;
      if (sc.pctLower >= 0.5) return `Farther from the subway than ${of(sc.pctLower, bl)}`;
      return mid('Closer to the subway', sc.pctHigher, 'farther', sc.pctLower, bl, sc);
  }
}

export function buildReport(geo, metrics, baseline) {
  const samples = baseline?.boroughs?.[geo.boro]?.samples || [];
  // Food is compared with random restaurant locations in the borough ("blocks with restaurants"); random tax lots rarely have 3+ graded restaurants.
  const foodSamples = baseline?.boroughs?.[geo.boro]?.foodSamples || [];
  const cats = CATS.map(c => {
    const value = metrics ? c.get(metrics) : null;
    const sc = scoreCat(c, value ?? null, c.key === 'food' ? foodSamples : samples);
    return { ...c, value: value ?? null, sc, line: sentence(c, sc, geo.boro) };
  });
  const scored = cats.filter(c => c.sc);
  const overall = scored.length >= 3 ? Math.round(scored.reduce((a, c) => a + c.sc.score, 0) / scored.length * 10) / 10 : null;
  return { geo, metrics, cats, overall, sampleN: samples.length, foodSampleN: foodSamples.filter(x => x.foodN >= 3).length };
}

// ---- busy-area context (never changes a score) ----
// Rule: Noise or Safety scores 3/10 or lower AND the block has at least 5 graded restaurants within the circle AND that
// restaurant count is higher than at least 90% of the borough's random sample lots (baseline foodN). Restaurant density is
// our foot-traffic proxy: it is already measured for every block and every sample lot, so no extra request is needed.
export function busyContext(rep, baseline) {
  const m = rep.metrics, n = m?.food?.graded;
  const low = rep.cats.filter(c => (c.key === 'noise' || c.key === 'safety') && c.sc && c.sc.score <= 3);
  if (!low.length || !(n >= 5)) return null;
  const vals = (baseline?.boroughs?.[rep.geo.boro]?.samples || []).map(s => s.foodN).filter(v => typeof v === 'number');
  if (vals.length < 20) return null;
  const share = vals.filter(v => v < n).length / vals.length;
  if (share < 0.9) return null;
  return { restaurants: n, share, low: low.map(c => c.key),
    text: `Busy commercial area: ${n} restaurants with a letter grade within 500 ft, more than ${share >= 1 ? 'any' : Math.floor(share * 100) + '%'} of the ${BORO_ADJ[rep.geo.boro]} locations we sampled. More people means more reports.` };
}

// ---- formatting helpers shared by page and card ----
export const fmtDist = m => { const ft = m * FT_PER_M; return ft < 1000 ? `${Math.round(ft / 10) * 10} ft` : `${(ft / 5280).toFixed(1)} mi`; };
const MON = ['Jan.', 'Feb.', 'March', 'April', 'May', 'June', 'July', 'Aug.', 'Sept.', 'Oct.', 'Nov.', 'Dec.'];
export const apDate = iso => { const [y, m, d] = iso.split('-').map(Number); return `${MON[m - 1]} ${d}, ${y}`; };
export const dayBefore = iso => { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() - 1); return d.toISOString().slice(0, 10); };
const ord = n => { const v = n % 100; return n + ((v >= 11 && v <= 13) ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] || 'th')); };
// "350 5 AVENUE" → "350 5th Avenue", "37-02 82 STREET" → "37-02 82nd Street" (house number is left alone)
export const titleCase = s => {
  const t = s.toLowerCase().replace(/(^|[\s\-\/(&.])([a-z])/g, (m, p, c) => p + c.toUpperCase()).replace(/\b(Nyc|Bbq|Usa|Ny)\b/g, m => m.toUpperCase()).replace(/\b(\d+)(St|Nd|Rd|Th)\b/g, (m, n, x) => n + x.toLowerCase());
  return t.replace(/^(\S+ )(?:(East|West|North|South|E|W|N|S) )?(\d+) (?=[A-Z])/, (m, h, dir, n) => h + (dir ? dir + ' ' : '') + ord(+n) + ' ');
};
export const valueText = (c, m) => {
  if (c.value === null) return null;
  switch (c.key) {
    case 'rats': return `${c.value} rodent complaint${c.value === 1 ? '' : 's'}`;
    case 'noise': return `${c.value.toLocaleString('en-US')} noise complaint${c.value === 1 ? '' : 's'}`;
    case 'safety': return `${c.value.toLocaleString('en-US')} crime complaint${c.value === 1 ? '' : 's'}`;
    case 'food': return `${m.food.A} of ${m.food.graded} restaurants graded A`;
    case 'trees': return `${c.value.toLocaleString('en-US')} tree${c.value === 1 ? '' : 's'}`;
    case 'transit': return `${fmtDist(c.value)} to ${m.subway.nearest[0].name}`;
  }
};
