// Share card renderer: card.html?a=<address>&f=story|og  → sets window.__cardReady (or __cardError) for render_card.mjs
import { geocode, allMetrics, buildReport, apDate, dayBefore, titleCase } from './core.mjs';
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const tone = s => s >= 7 ? 'good' : s >= 4 ? 'mid' : 'bad';
const p = new URLSearchParams(location.search);
const fmt = p.get('f') === 'og' ? 'og' : 'story';

try {
  const baseline = await (await fetch('data/baseline.json')).json();
  const geo = await geocode(p.get('a') || '');
  if (!geo) throw new Error('address not found');
  const rep = buildReport(geo, await allMetrics(geo.lat, geo.lon, baseline.windows), baseline);
  const addr = titleCase(geo.label), where = [geo.neighborhood, geo.borough].filter(Boolean).join(', ');
  const W = baseline.windows;
  const ov = rep.overall === null ? '' : rep.overall.toFixed(1);
  const c = document.getElementById('c');
  if (fmt === 'story') {
    c.innerHTML = `<div class="story">
      <div class="head"><div class="brand"><img src="assets/logo-white.svg" alt=""><span class="tag">Block Report Card</span></div>
        <p class="addr" style="${addr.length > 22 ? 'font-size:56px;padding-right:230px' : 'padding-right:230px'}">${esc(addr)}</p><p class="where">${esc(where)}</p>
        ${ov ? `<div class="ov"><b>${ov}<small>/10</small></b><span>Block score</span></div>` : ''}</div>
      <div class="rows">${rep.cats.map(k => k.sc
        ? `<div class="row"><h4>${k.label}</h4><div class="sc ${tone(k.sc.score)}">${k.sc.score}<small>/10</small></div><p class="ln">${esc(k.line)}</p></div>`
        : `<div class="row na"><h4>${k.label}</h4><div class="sc">n/a</div><p class="ln">${k.key === 'food' ? 'Too few graded restaurants nearby' : 'Not available'}</p></div>`).join('')}</div>
      <div class="foot"><p class="src">Official NYC open data within 500 ft. 311: ${apDate(W.s311.start)} to ${apDate(dayBefore(W.s311.end))}. NYPD: ${apDate(W.nypd.start)} to ${apDate(dayBefore(W.nypd.end))}. Compared with ${rep.sampleN} random ${geo.borough} locations.</p>
        <p class="url">Check your block: how2newyork.com/block</p></div></div>`;
  } else {
    c.innerHTML = `<div class="og"><div class="left"><img src="assets/logo-white.svg" alt=""><span class="tag">Block Report Card</span>
        <p class="addr" style="${addr.length > 20 ? 'font-size:38px' : ''}">${esc(addr)}</p><p class="where">${esc(where)}</p>
        ${ov ? `<p class="ov"><b>${ov}</b>/10 block score</p>` : ''}</div>
      <div class="right"><div class="tiles">${rep.cats.map(k => k.sc
        ? `<div class="tile"><h4>${k.label}</h4><div class="sc ${tone(k.sc.score)}">${k.sc.score}<small>/10</small></div></div>`
        : `<div class="tile na"><h4>${k.label}</h4><div class="sc">n/a</div></div>`).join('')}</div>
        <p class="url">how2newyork.com/block</p></div></div>`;
  }
  await document.fonts.ready;
  await Promise.all([...document.images].map(i => i.complete ? 0 : new Promise(r => { i.onload = i.onerror = r; })));
  window.__report = { addr, overall: rep.overall, cats: rep.cats.map(k => ({ key: k.key, value: k.value, score: k.sc?.score ?? null, line: k.line })) };
  window.__cardReady = true;
} catch (e) { window.__cardError = e.message; }
