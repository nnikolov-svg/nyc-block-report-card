// Block Report Card page script. Same file runs locally (served as /block/app.mjs) and live (theme assets/block/app.js?v=<ver>).
// core + data files are resolved relative to this script, and the ?v= cache-buster is passed on to them.
const SELF = new URL(import.meta.url);
const V = SELF.search;
const C = await import(new URL('core' + (SELF.pathname.endsWith('.mjs') ? '.mjs' : '.js') + V, SELF).href);
const { geosearch, matchAddress, shortLabel, suggest, allMetrics, buildReport, busyContext, setStations, valueText, fmtDist, apDate, dayBefore, titleCase, SOURCES, BORO_NAME, RADIUS_M } = C;

const $ = id => document.getElementById(id);
const ROOT = $('blk');
// Public URL used in share links: the page tells us (live → https://how2newyork.com/block/), else this page.
const PUBLIC_BASE = ROOT?.dataset.share || location.origin + location.pathname;
const TRANSIT_URL = ROOT?.dataset.transit || 'https://how2newyork.com/nyc-transit/';
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const tone = s => s >= 7 ? 'good' : s >= 4 ? 'mid' : 'bad';
const ROUTE_COLORS = { 1: '#EE352E', 2: '#EE352E', 3: '#EE352E', 4: '#00933C', 5: '#00933C', 6: '#00933C', 7: '#B933AD', A: '#0039A6', C: '#0039A6', E: '#0039A6', B: '#FF6319', D: '#FF6319', F: '#FF6319', M: '#FF6319', G: '#6CBE45', J: '#996633', Z: '#996633', L: '#7C858C', N: '#FCCC0A', Q: '#FCCC0A', R: '#FCCC0A', W: '#FCCC0A', S: '#808183', SIR: '#0039A6' };
const route = r => `<span class="route" style="background:${ROUTE_COLORS[r] || '#555'};${'NQRW'.includes(r) && r.length === 1 ? 'color:#111' : ''}">${esc(r)}</span>`;

// ---- static data: borough comparison + station list (no live baseline queries) ----
const getData = f => fetch(new URL('data/' + f + V, SELF)).then(r => r.ok ? r.json() : null).catch(() => null);
const baselineP = getData('baseline.json');
const stationsP = getData('stations.json').then(j => { if (j) setStations(j.stations); return j; });

// ---- 24 h cache per address in localStorage (every access wrapped: private mode / blocked storage just means no cache) ----
const DAY = 864e5, PFX = 'h2nyblk:';
const cache = {
  get(k) { try { const v = JSON.parse(localStorage.getItem(PFX + k)); if (v && Date.now() - v.t < DAY) return v.d; } catch {} return null; },
  set(k, d) {
    const val = JSON.stringify({ t: Date.now(), d });
    try { localStorage.setItem(PFX + k, val); } catch {
      try { Object.keys(localStorage).filter(x => x.startsWith(PFX)).forEach(x => localStorage.removeItem(x)); localStorage.setItem(PFX + k, val); } catch {}
    }
  },
  prune() { try { for (const k of Object.keys(localStorage)) if (k.startsWith(PFX)) { const v = JSON.parse(localStorage.getItem(k) || 'null'); if (!v || Date.now() - v.t >= DAY) localStorage.removeItem(k); } } catch {} },
};
cache.prune();

function status(msg, err) { const s = $('status'); s.textContent = msg; s.className = 'status' + (err ? ' err' : ''); }
function notice(html) { const n = $('notice'); n.innerHTML = html || ''; n.hidden = !html; }
const BUSY = 'City data is busy, try again in a minute.';
const retryBtn = '<button type="button" class="nbtn" data-act="retry">Try again</button>';

let current = null; // { kind: 'text', text } or { kind: 'geo', geo, others }
let runId = 0;

async function run(address) {
  const id = ++runId;
  current = { kind: 'text', text: address };
  $('report').hidden = true; notice('');
  status('Finding the address…');
  const key = 'g1:' + address.toLowerCase().replace(/\s+/g, ' ').trim();
  let res = cache.get(key);
  if (!res) {
    try { res = await geosearch(address); } catch (e) {
      if (id !== runId) return;
      status(''); return notice(`<p class="nt">The address service did not answer. ${BUSY}</p>${retryBtn}`);
    }
    if (res.cands.length) cache.set(key, res);
  }
  if (id !== runId) return;
  const m = matchAddress(address, res);
  if (m.kind === 'nonnyc') { status(''); return notice(`<p class="nt"><b>NYC addresses only.</b> This tool covers the five boroughs of New York City. Try an address like “350 5th Ave, Manhattan”.</p>`); }
  if (m.kind === 'none') return status('We could not find that address in the five boroughs. Try a house number and street, like “350 5th Ave, Manhattan”.', true);
  if (m.kind === 'nostreet') return status('Type a house number and street, like “123 Bedford Ave, Brooklyn”.', true);
  if (m.kind === 'suggest') {
    status('');
    const [first, ...rest] = m.alts;
    choices = m.alts;
    return notice(`<p class="nt">We could not find “${esc(address)}” exactly.</p>
      <p class="dym">Did you mean <b>${esc(shortLabel(first))}</b>?</p>
      <button type="button" class="nbtn" data-act="pick" data-i="0">Show ${esc(titleCase(first.label))}</button>
      ${rest.length ? `<p class="nt small">Other matches:</p><div class="nalts">${rest.map((c, i) => `<button type="button" class="nlink" data-act="pick" data-i="${i + 1}">${esc(shortLabel(c))}</button>`).join('')}</div>` : ''}`);
  }
  await report(m.geo, m.others, id);
}
let choices = [];

async function report(geo, others = [], id = ++runId) {
  current = { kind: 'geo', geo, others };
  $('report').hidden = true; notice('');
  status(`Pulling city records around ${titleCase(geo.label)}…`);
  const [baseline] = await Promise.all([baselineP, stationsP]);
  if (id !== runId) return;
  if (!baseline) return status('The borough comparison data did not load, so we cannot score this block right now. Please reload the page.', true);
  const W = baseline.windows;
  const key = `m1:${geo.boro}:${geo.label}:${W.s311.end}:${W.nypd.end}:${W.food.asOf}`;
  let metrics = cache.get(key);
  if (!metrics) {
    metrics = await allMetrics(geo.lat, geo.lon, W);
    if (id !== runId) return;
    if (!Object.keys(metrics.errors).length) cache.set(key, metrics); // only complete reports are cached
  }
  const errs = metrics.errors || {};
  const cityKeys = ['s311', 'crime', 'trees', 'food'];
  if (cityKeys.every(k => errs[k])) { // nothing came back from the city
    status('');
    return notice(`<p class="nt"><b>${cityKeys.some(k => errs[k] === 'busy') ? BUSY : 'City data is not available right now. Please try again later.'}</b></p>${retryBtn}`);
  }
  const rep = buildReport(geo, metrics, baseline);
  render(rep, baseline);
  status('');
  const notes = [];
  const busyK = cityKeys.filter(k => errs[k] === 'busy');
  if (busyK.length) {
    const nm = { s311: 'rat and noise complaints', crime: 'crime reports', trees: 'trees', food: 'restaurant grades' };
    notes.push(`<p class="nt"><b>${BUSY}</b> Not loaded: ${busyK.map(k => nm[k]).join(', ')}.</p>${retryBtn}`);
  }
  if (others.length) notes.push(`<p class="nt small">The same address also exists in ${others.map((c, i) => `<button type="button" class="nlink" data-act="other" data-i="${i}">${esc(c.borough)}</button>`).join(' and ')}.</p>`);
  notice(notes.join(''));
  document.title = `${titleCase(geo.label)}: Block Report Card | How2NewYork`;
}

$('notice').addEventListener('click', e => {
  const b = e.target.closest('button[data-act]'); if (!b) return;
  const act = b.dataset.act;
  if (act === 'retry') { if (current?.kind === 'geo') report(current.geo, current.others); else if (current) run(current.text); }
  if (act === 'pick' || act === 'other') {
    const c = act === 'pick' ? choices[+b.dataset.i] : current.others[+b.dataset.i];
    if (!c) return;
    const lbl = shortLabel(c);
    q.value = lbl;
    history.pushState(null, '', '?a=' + encodeURIComponent(lbl));
    report(c, []);
  }
});

function render(rep, baseline) {
  const { geo, metrics: m, cats } = rep;
  const B = BORO_NAME[geo.boro];
  const addr = titleCase(geo.label);
  $('r-where').textContent = [geo.neighborhood, geo.borough].filter(Boolean).join(', ');
  $('r-addr').textContent = addr;
  $('r-meta').textContent = `Everything within ${RADIUS_M} m (about 500 ft) of this address, compared with ${rep.sampleN} random locations in ${B}.`;
  $('r-overall').innerHTML = rep.overall === null
    ? `<div class="big" style="font-size:22px">Not enough data</div>`
    : `<div class="big">${rep.overall.toFixed(1)}<small>/10</small></div><div class="lbl">Block score</div>`;
  const ctx = busyContext(rep, baseline);
  $('r-ctx').hidden = !ctx;
  $('r-ctx').textContent = ctx ? ctx.text : '';

  $('r-cats').innerHTML = cats.map(c => {
    if (!c.sc) {
      const e = m.errors?.[{ rats: 's311', noise: 's311', safety: 'crime', food: 'food', trees: 'trees', transit: 'subway' }[c.key]];
      const why = e === 'busy' ? 'City data was busy. Try again in a minute.'
        : c.key === 'food' && m.food && m.food.graded < 3 ? (m.food.graded === 0 ? 'No restaurants with a letter grade within 500 ft' : `Only ${m.food.graded} restaurant${m.food.graded === 1 ? '' : 's'} with a letter grade within 500 ft, too few to score`) : 'Not available';
      return `<div class="cat na"><div class="top"><h4>${c.label}</h4><span class="sc">n/a</span></div><p class="ln">${why}</p></div>`;
    }
    const t = tone(c.sc.score);
    return `<div class="cat"><div class="top"><h4>${c.label}</h4><span class="sc ${t}">${c.sc.score}<small>/10</small></span></div>
      <div class="bar"><i class="bg-${t}" style="width:${c.sc.score * 10}%"></i></div>
      <p class="ln">${esc(c.line)}</p><p class="raw">${esc(valueText(c, m))}</p></div>`;
  }).join('');

  // details
  const W = baseline.windows;
  let d = '';
  if (m.s311 && Object.keys(m.s311.noiseTypes).length) {
    const nt = Object.entries(m.s311.noiseTypes).sort((a, b) => b[1] - a[1]);
    d += `<h3>What the noise complaints were about</h3><div class="chips">${nt.map(([k, v]) => `<span>${esc(k)}: <b>${v.toLocaleString('en-US')}</b></span>`).join('')}</div>`;
  }
  if (m.crime) d += `<h3>Crime reports by type</h3><div class="chips"><span>Felonies: <b>${m.crime.felony}</b></span><span>Misdemeanors: <b>${m.crime.misdemeanor}</b></span><span>Violations: <b>${m.crime.violation}</b></span></div>`;
  if (m.food && m.food.list.length) {
    const list = m.food.list.filter(x => x.dist !== null).sort((a, b) => a.dist - b.dist).slice(0, 10);
    d += `<h3>Restaurant grades nearby</h3><p class="bmeta">A ${m.food.A} · B ${m.food.B} · C ${m.food.C} (latest letter grade of each restaurant). Closest ${list.length}:</p>
      <table class="tbl"><thead><tr><th>Grade</th><th>Restaurant</th><th class="hide-m">Cuisine</th><th>Graded</th></tr></thead><tbody>
      ${list.map(x => `<tr><td><span class="grade ${x.grade}">${x.grade}</span></td><td>${esc(titleCase(x.name))}</td><td class="hide-m">${esc(x.cuisine)}</td><td>${apDate(x.date)}</td></tr>`).join('')}</tbody></table>`;
  }
  if (m.subway) {
    d += `<h3>Nearest subway stations</h3><ul class="stations">${m.subway.nearest.map(s => `<li>${s.routes.map(route).join('')} <b>${esc(s.name)}</b> · ${fmtDist(s.dist)} in a straight line</li>`).join('')}</ul>
      <p><a href="${esc(TRANSIT_URL)}">Live subway status on How2NewYork →</a></p>`;
  }
  $('r-details').innerHTML = d;

  $('m-text').textContent = `We picked ${rep.sampleN} random tax lots across ${B} (from the city's PLUTO file) and measured each one exactly the way we measured your block: the same ${RADIUS_M} m circle and the same dates. Each score says how much of that sample your block beats: 10 means better than almost all of it, 1 means worse than almost all of it. Food grades are different: they are compared with ${rep.foodSampleN} random ${B} restaurants (the share of A grades within the same circle around each one), and only scored where at least 3 nearby restaurants have a letter grade. The block score is the average of the category scores. The "busy commercial area" note appears when Noise or Safety scores 3 or lower and the block has more graded restaurants nearby than at least 90% of the sampled ${B} locations; it never changes a score.`;
  const src = [
    [SOURCES.s311, `rodent and noise complaints, ${apDate(W.s311.start)} to ${apDate(dayBefore(W.s311.end))}`],
    [SOURCES.nypd, `crime complaints reported ${apDate(W.nypd.start)} to ${apDate(dayBefore(W.nypd.end))} (the latest the NYPD has released)`],
    [SOURCES.food, `latest letter grade per restaurant, data through ${apDate(W.food.asOf)}`],
    [SOURCES.trees, 'living trees (structure "Full") in the current Parks inventory'],
    [SOURCES.subway, 'station locations and daytime routes'],
    [SOURCES.pluto, `random sample of ${B} tax lots for the comparison (the food comparison samples restaurants from the DOHMH file), built ${apDate(baseline.built.slice(0, 10))}`],
    [SOURCES.geo, 'address lookup'],
  ];
  $('m-sources').innerHTML = src.map(([s, what]) => `<li><a href="${s.url}" target="_blank" rel="noopener">${esc(s.name)}</a>${s.id ? ` (${s.id})` : ''}: ${esc(what)}</li>`).join('');

  // share
  const url = PUBLIC_BASE + '?a=' + encodeURIComponent(shortLabel(geo));
  const short = cats.filter(c => c.sc).map(c => `${c.label} ${c.sc.score}/10`).join(' · ');
  const text = `My block, ${addr}: ${short}. How's yours?`;
  $('sh-x').href = 'https://twitter.com/intent/tweet?' + new URLSearchParams({ text, url });
  $('sh-fb').href = 'https://www.facebook.com/sharer/sharer.php?' + new URLSearchParams({ u: url });
  $('sh-rd').href = 'https://www.reddit.com/submit?' + new URLSearchParams({ url, title: `${addr} block report card: ${short}` });
  $('copy').textContent = 'Copy link';
  $('copy').onclick = async () => { try { await navigator.clipboard.writeText(url); $('copy').textContent = 'Link copied'; } catch { prompt('Copy this link:', url); } };
  $('report').hidden = false;
}

// ---- search + autocomplete ----
const q = $('q'), sug = $('sug');
let tmr, sel = -1, items = [];
q.addEventListener('input', () => {
  clearTimeout(tmr);
  const v = q.value.trim();
  if (v.length < 4) { sug.hidden = true; return; }
  tmr = setTimeout(async () => {
    try { items = await suggest(v); } catch { items = []; }
    sel = -1;
    sug.innerHTML = items.map((t, i) => `<li role="option" data-i="${i}">${esc(titleCase(t.replace(/, USA$/, '')))}</li>`).join('');
    sug.hidden = !items.length;
  }, 250);
});
q.addEventListener('keydown', e => {
  if (sug.hidden) return;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault(); sel = (sel + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    [...sug.children].forEach((li, i) => li.setAttribute('aria-selected', i === sel));
  } else if (e.key === 'Enter' && sel >= 0) { e.preventDefault(); pick(items[sel]); }
  else if (e.key === 'Escape') sug.hidden = true;
});
sug.addEventListener('mousedown', e => { const li = e.target.closest('li'); if (li) { e.preventDefault(); pick(items[+li.dataset.i]); } });
q.addEventListener('blur', () => setTimeout(() => { sug.hidden = true; }, 150));
function pick(t) { q.value = t.replace(/, USA$/, ''); sug.hidden = true; go(); }
function go() {
  const v = q.value.trim(); if (!v) return;
  history.pushState(null, '', '?a=' + encodeURIComponent(v));
  run(v);
}
$('f').addEventListener('submit', e => { e.preventDefault(); go(); });
window.addEventListener('popstate', () => { const a = new URLSearchParams(location.search).get('a'); if (a) { q.value = a; run(a); } });
const a0 = new URLSearchParams(location.search).get('a');
if (a0) { q.value = a0; run(a0); }
