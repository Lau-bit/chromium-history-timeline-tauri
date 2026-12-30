// Behavioural test suite for chromium-history-timeline, driven over CDP against
// the running release build. Asserts on what the UI actually renders.
//   CDP_PORT=9401 node ui-tests.mjs
import fs from 'node:fs';

const port = process.env.CDP_PORT || '9401';
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const page = list.find((t) => t.type === 'page' && t.title.includes('Chromium History'));
if (!page) { console.error('app not found on CDP port ' + port); process.exit(1); }

const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0;
const pending = new Map();
ws.addEventListener('message', (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
});
await new Promise((r) => ws.addEventListener('open', r));

function send(method, params = {}) {
  const mid = ++id;
  return new Promise((r) => { pending.set(mid, r); ws.send(JSON.stringify({ id: mid, method, params })); });
}
async function ev(expr) {
  const res = await send('Runtime.evaluate', { expression: `(async()=>{${expr}})()`, awaitPromise: true, returnByValue: true });
  if (res.result?.exceptionDetails) throw new Error(JSON.stringify(res.result.exceptionDetails.exception?.description || res.result.exceptionDetails).slice(0, 300));
  return res.result?.result?.value;
}

const results = [];
let failures = 0;
async function test(name, fn) {
  try {
    const detail = await fn();
    results.push({ name, ok: true, detail });
    console.log(`  PASS  ${name}${detail ? ` — ${detail}` : ''}`);
  } catch (err) {
    failures++;
    results.push({ name, ok: false, detail: String(err.message || err) });
    console.log(`  FAIL  ${name} — ${String(err.message || err).slice(0, 220)}`);
  }
}
const assert = (cond, msg) => { if (!cond) throw new Error(msg); };

// Helpers evaluated inside the page.
const SETUP = `
window.__t = {
  q: (s) => document.querySelector(s),
  all: (s) => [...document.querySelectorAll(s)],
  wait: (ms) => new Promise(r => setTimeout(r, ms)),
  tab: async (t) => { document.querySelector('[data-tab="'+t+'"]').click(); await new Promise(r=>setTimeout(r,1600)); },
  set: async (id, val, prop='value') => { const e=document.querySelector('#'+id); e[prop]=val; e.dispatchEvent(new Event('change',{bubbles:true})); await new Promise(r=>setTimeout(r,700)); },
  mode: async (m, ms=900) => { document.querySelector('[data-timeline-mode="'+m+'"]').click(); await new Promise(r=>setTimeout(r,ms)); },
  num: (s) => Number(String(s).replace(/\\D/g,'')),
  dates: async (from, to) => { for (const [id, v] of [['date-from', from], ['date-to', to]]) { const e=document.querySelector('#'+id); e.value=v; e.dispatchEvent(new Event('change',{bubbles:true})); await new Promise(r=>setTimeout(r,900)); } },
  click: async (sel, ms=900) => { document.querySelector(sel).click(); await new Promise(r=>setTimeout(r,ms)); },
};
return 'ready';
`;
await ev(SETUP);

console.log('\n== Sites tab ==');
await ev(`await __t.tab('sites'); await __t.click('#site-reset', 1500); return 1;`);

await test('reset yields the all-time window', async () => {
  const r = await ev(`return {h:__t.q('.sites-coverage h2').textContent, count:__t.q('.sites-count').textContent};`);
  assert(r.h === 'All time', `heading was "${r.h}"`);
  return r.count;
});

await test('coverage figures are internally consistent', async () => {
  const r = await ev(`
    const f = __t.all('.coverage-figures dd').map(d => Number(d.textContent.replace(/\\D/g,'')));
    const rows = __t.all('.site-group').length;
    return { visits:f[0], pages:f[1], domains:f[2], rows };
  `);
  assert(r.visits > 0 && r.pages > 0 && r.domains > 0, 'a figure was zero');
  assert(r.pages <= r.visits, `pages ${r.pages} exceeds visits ${r.visits}`);
  assert(r.domains <= r.pages, `domains ${r.domains} exceeds pages ${r.pages}`);
  return `${r.visits} visits / ${r.pages} pages / ${r.domains} domains`;
});

await test('group totals equal the sum of their rows', async () => {
  const r = await ev(`
    await __t.click('#site-expand', 1500);
    const g = __t.all('.site-group')[0];
    const head = Number(g.querySelector('summary em').textContent.replace(/\\D/g,''));
    const rows = [...g.querySelectorAll('.site-row > span:nth-of-type(1)')]
      .map(s => Number(s.textContent.replace(/\\D/g,''))).reduce((a,b)=>a+b,0);
    const name = g.querySelector('summary strong').textContent.trim();
    await __t.click('#site-expand', 1200);
    return { name, head, rows };
  `);
  assert(r.head === r.rows, `${r.name}: header says ${r.head}, rows sum to ${r.rows}`);
  return `${r.name}: ${r.head} == ${r.rows}`;
});

await test('sorting by visits actually orders descending', async () => {
  const r = await ev(`
    await __t.set('site-group','flat');
    await __t.set('site-sort','visits');
    await __t.set('site-dir','desc');
    return __t.all('.site-row > span:nth-of-type(1)').slice(0,12).map(s=>Number(s.textContent.replace(/\\D/g,'')));
  `);
  for (let i = 1; i < r.length; i++) assert(r[i] <= r[i - 1], `not descending at ${i}: ${r[i-1]} then ${r[i]}`);
  return `top: ${r.slice(0, 4).join(' >= ')}`;
});

await test('ascending direction reverses the order', async () => {
  const r = await ev(`
    await __t.set('site-dir','asc');
    return __t.all('.site-row > span:nth-of-type(1)').slice(0,10).map(s=>Number(s.textContent.replace(/\\D/g,'')));
  `);
  for (let i = 1; i < r.length; i++) assert(r[i] >= r[i - 1], `not ascending at ${i}`);
  await ev(`await __t.set('site-dir','desc'); return 1;`);
  return `bottom: ${r.slice(0, 4).join(' <= ')}`;
});

await test('every sort key renders without error', async () => {
  const r = await ev(`
    const out = {};
    for (const s of ['visits','pages','saved','active','rate','span','last','first','domain']) {
      await __t.set('site-sort', s);
      out[s] = __t.all('.site-row').length;
    }
    await __t.set('site-sort','visits');
    return out;
  `);
  for (const [k, v] of Object.entries(r)) assert(v > 0, `sort "${k}" rendered ${v} rows`);
  return `9 keys, ${r.visits} rows each`;
});

await test('min-visits filter is a real floor', async () => {
  const r = await ev(`
    await __t.set('site-min-visits','100');
    const mins = __t.all('.site-row > span:nth-of-type(1)').map(s=>Number(s.textContent.replace(/\\D/g,'')));
    const count = __t.q('.sites-count').textContent;
    await __t.set('site-min-visits','0');
    return { min: Math.min(...mins), n: mins.length, count };
  `);
  assert(r.min >= 100, `a row with ${r.min} visits survived a 100+ filter`);
  return `${r.n} rows, lowest ${r.min}`;
});

await test('root/subdomain filters partition the set', async () => {
  const r = await ev(`
    const n = (s) => Number(__t.q('.sites-count').textContent.replace(/,/g,'').match(/^(\\d+)/)[1]);
    await __t.set('site-kind','all');   const all = n();
    await __t.set('site-kind','root');  const root = n();
    await __t.set('site-kind','subdomain'); const sub = n();
    await __t.set('site-kind','all');
    return { all, root, sub };
  `);
  assert(r.root + r.sub === r.all, `root ${r.root} + sub ${r.sub} != all ${r.all}`);
  return `${r.root} root + ${r.sub} sub = ${r.all}`;
});

await test('text filter matches parent domains too', async () => {
  const r = await ev(`
    const i = __t.q('#site-query'); i.value = 'google'; i.dispatchEvent(new Event('input',{bubbles:true}));
    await __t.wait(800);
    const names = __t.all('.site-row strong').map(s=>s.textContent.trim());
    const i2 = __t.q('#site-query'); i2.value=''; i2.dispatchEvent(new Event('input',{bubbles:true}));
    await __t.wait(800);
    return names;
  `);
  assert(r.length > 0, 'no rows matched "google"');
  assert(r.every((n) => n.includes('google')), `a non-matching row survived: ${r.find(n=>!n.includes('google'))}`);
  return `${r.length} rows, all containing "google"`;
});

await test('draw limit caps rows and reports the remainder', async () => {
  const r = await ev(`
    await __t.set('site-limit','50');
    const rows = __t.all('.site-row').length;
    const note = __t.q('.sites-truncated')?.textContent || '';
    await __t.set('site-limit','150');
    return { rows, note };
  `);
  assert(r.rows === 50, `limit 50 drew ${r.rows} rows`);
  assert(/\d+ more/.test(r.note), `no truncation note: "${r.note}"`);
  return r.note.trim().slice(0, 60);
});

await test('window presets recompute against the data end, not today', async () => {
  const r = await ev(`
    const out = {};
    for (const w of ['30','90','0']) {
      await __t.click('[data-site-window="'+w+'"]', 1500);
      out[w] = { sub: __t.q('.sites-coverage header p').textContent,
                 visits: Number(__t.q('.coverage-figures dd').textContent.replace(/\\D/g,'')) };
    }
    return out;
  `);
  assert(r['30'].visits < r['90'].visits, `30d (${r['30'].visits}) not smaller than 90d (${r['90'].visits})`);
  assert(r['90'].visits < r['0'].visits, `90d not smaller than all-time`);
  return `30d ${r['30'].visits} < 90d ${r['90'].visits} < all ${r['0'].visits}`;
});

await test('dates the wrong way round are put in order', async () => {
  const r = await ev(`
    await __t.dates('2026-07-01', '2026-02-01');
    return { from: __t.q('#date-from').value, to: __t.q('#date-to').value, rows: __t.all('.site-row').length };
  `);
  assert(r.from === '2026-02-01' && r.to === '2026-07-01' && r.rows > 0, JSON.stringify(r));
  return `${r.from} to ${r.to}`;
});

await test('dates without any visits give an empty page, not a crash', async () => {
  const r = await ev(`
    await __t.click('[data-range-all]'); await __t.dates('2099', '2099');
    const sites = { sub: __t.q('.sites-coverage header p').textContent, rows: __t.all('.site-row').length };
    await __t.tab('timeline');
    const empty = {};
    for (const m of ['year','2d','list']) { await __t.mode(m, 400); empty[m] = __t.q('#view h2').textContent; }
    // All has dates of its own and a way back from there.
    await __t.mode('all'); const own = __t.all('.long-chart rect.cell').length;
    await __t.dates('2099', '2099'); const all = { own, note: __t.q('.long-view > p').textContent, title: __t.q('.long-when h2').textContent };
    await __t.click('.long-when button', 1200); all.back = __t.all('.long-chart rect.cell').length; await __t.click('[data-range-all]');
    await __t.tab('sites'); await __t.click('#site-reset', 1600);
    return { ...sites, empty, all };
  `);
  assert(/No visits in this window/.test(r.sub) && r.rows === 0, `${r.rows} rows in 2099: ${r.sub}`);
  assert(Object.values(r.empty).every((t) => t === 'No visits on these dates'), JSON.stringify(r.empty));
  assert(r.all.own > 0 && r.all.note === 'No visits on these dates.' && r.all.title.includes('2099') && r.all.back > 0, JSON.stringify(r.all));
  return r.sub;
});

await test('span bars stay inside their track', async () => {
  const r = await ev(`
    await __t.set('site-group','flat');
    let bad = 0, checked = 0, worst = 0;
    for (const bar of __t.all('.site-span:not(.legend-sample)')) {
      const i = bar.querySelector('i'); if (!i) continue;
      const a = i.getBoundingClientRect(), b = bar.getBoundingClientRect();
      if (b.width < 1) continue;
      checked++;
      const over = Math.max(a.right - b.right, b.left - a.left);
      if (over > 0.6) { bad++; worst = Math.max(worst, over); }
    }
    await __t.set('site-group','parent');
    return { bad, checked, worst: Math.round(worst) };
  `);
  assert(r.bad === 0, `${r.bad}/${r.checked} bars overflow their track by up to ${r.worst}px`);
  return `${r.checked} bars within bounds`;
});

await test('legend toggles and reset restores it', async () => {
  const r = await ev(`
    await __t.click('#site-legend', 800); const hidden = !!__t.q('.sites-legend');
    await __t.click('#site-legend', 800); const shown = !!__t.q('.sites-legend');
    await __t.click('#site-legend', 800);
    await __t.click('#site-reset', 1500); const afterReset = !!__t.q('.sites-legend');
    return { hidden, shown, afterReset };
  `);
  assert(r.hidden === false && r.shown === true && r.afterReset === true, JSON.stringify(r));
  return 'toggle + reset behave';
});

await test('tooltips are present on every figure', async () => {
  const r = await ev(`
    // The legend's sample bar is decorative and deliberately has no tooltip.
    const need = ['.site-row .site-span','.site-row > span','.site-id .site-dates','.coverage-figures div',
                  '.coverage-track','#site-sort','#site-query','#site-limit','#site-group','#site-browser'];
    const missing = need.filter(s => { const e=__t.q(s); return !e || !e.getAttribute('title'); });
    return { missing, total: __t.all('.sites-view [title]').length };
  `);
  assert(r.missing.length === 0, `no title on: ${r.missing.join(', ')}`);
  return `${r.total} tooltipped elements`;
});

console.log('\n== Timeline tab ==');
await test('2D labels never escape the lane field', async () => {
  const r = await ev(`
    await __t.tab('timeline');
    await __t.mode('2d');
    const s = __t.q('#setting-labels'); if (!s.checked) s.click();
    await __t.wait(1500);
    const out = {};
    for (const d of ['compact','comfortable','roomy']) {
      await __t.set('setting-density', d);
      let over = 0, shown = 0, worst = 0;
      for (const el of __t.all('.visit-label')) {
        if (getComputedStyle(el).display === 'none') continue;
        shown++;
        const f = el.closest('.lane-field');
        const a = el.getBoundingClientRect(), b = f.getBoundingClientRect();
        const o = Math.max(a.right-b.right, a.bottom-b.bottom, b.left-a.left, b.top-a.top);
        if (o > 0.5) { over++; worst = Math.max(worst, o); }
      }
      out[d] = { shown, over, worst: Math.round(worst) };
    }
    await __t.set('setting-density','comfortable');
    if (__t.q('#setting-labels').checked) __t.q('#setting-labels').click();
    await __t.wait(900);
    return out;
  `);
  for (const [d, v] of Object.entries(r)) assert(v.over === 0, `${d}: ${v.over}/${v.shown} labels clipped by ${v.worst}px`);
  return Object.entries(r).map(([d, v]) => `${d} ${v.shown} ok`).join(', ');
});

await test('lane count caps lanes per day and raising it shows more', async () => {
  // A day is capped at min(setting, distinct domains) plus one "Other" row, so
  // a sparse day pins at its own domain count no matter what the setting says.
  // Assert the invariant across every card, and growth on the busiest.
  const r = await ev(`
    const out = {};
    for (const n of ['5','14']) {
      await __t.set('setting-lanes', n); await __t.wait(900);
      out[n] = __t.all('.day-map').map(d => d.querySelectorAll('.lane-label').length);
    }
    await __t.set('setting-lanes','7');
    return out;
  `);
  for (const [setting, lanes] of Object.entries(r)) {
    const cap = Number(setting) + 1;
    const over = lanes.filter((n) => n > cap);
    assert(over.length === 0, `setting ${setting} produced ${over.join(',')} lanes (cap ${cap})`);
  }
  assert(Math.max(...r['14']) > Math.max(...r['5']), `raising to 14 did not add lanes: ${JSON.stringify(r)}`);
  return `5 -> [${r['5']}], 14 -> [${r['14']}]`;
});

await test('all timeline modes render', async () => {
  const r = await ev(`
    const out = {};
    for (const m of ['all','year','month','week','day','2d','list']) {
      document.querySelector('[data-timeline-mode="'+m+'"]').click();
      await __t.wait(1200);
      out[m] = __t.q('#view').children.length;
    }
    document.querySelector('[data-timeline-mode="2d"]').click(); await __t.wait(1200);
    return out;
  `);
  for (const [m, n] of Object.entries(r)) assert(n > 0, `mode ${m} rendered nothing`);
  return Object.keys(r).join(', ');
});

await test('every mode counts the whole history', async () => {
  // The defect this replaces: all modes were made of the newest 700 visits, so "month" was two days.
  const r = await ev(`
    const total = __t.num(__t.q('#summary dd').textContent), out = {};
    await __t.mode('all'); out.all = __t.num(__t.q('.long-view header p').textContent.match(/([\\d,]+) visits/)[1]);
    for (const m of ['year','month','week','day']) {
      await __t.mode(m); let sum = 0, pages = 0;
      for (;;) {
        const seen = [...new Set(__t.all('.period-open').map(b => b.dataset.openFrom))];
        for (const c of __t.all('.period-card')) sum += __t.num(c.querySelector('.period-metrics strong').textContent);
        pages++;
        const next = __t.q('[data-timeline-page="older"]');
        if (!next || next.disabled) break;
        next.click(); await __t.wait(120);
      }
      out[m] = sum; out[m + 'Pages'] = pages;
    }
    return { total, out };
  `);
  for (const m of ['all', 'year', 'month', 'week', 'day']) assert(r.out[m] === r.total, `${m} adds up to ${r.out[m]}, the database holds ${r.total}`);
  return `${r.total} visits in each; ${r.out.dayPages} pages of days`;
});

await test('2D and List page through every single day, whole', async () => {
  const r = await ev(`
    await __t.mode('day'); const out = {};
    for (const [m, sel] of [['2d', '.day-map h2'], ['list', '.day > h2']]) {
      await __t.mode(m); const days = []; let most = 0, pages = 0;
      for (;;) {
        days.push(...__t.all(sel).map(h => h.textContent));
        most = Math.max(most, __t.all('.visit-dot, .visit').length); pages++;
        const next = __t.q('[data-timeline-page="older"]'); if (next.disabled) break;
        const was = __t.q('.timeline-pager span').textContent; next.click();
        for (let i = 0; i < 100 && __t.q('.timeline-pager span').textContent === was; i++) await __t.wait(30);
      }
      out[m] = { days: days.length, unique: new Set(days).size, sorted: days.every((d, i) => !i || d < days[i-1]), most, pages };
    }
    await __t.click('[data-timeline-page="first"]');
    return out;
  `);
  assert(r['2d'].days === r['2d'].unique && r['2d'].sorted && r.list.sorted, JSON.stringify(r));
  assert(r['2d'].days === r.list.days && r['2d'].most === r.list.most, `2D and List disagree: ${JSON.stringify(r)}`);
  return `${r['2d'].days} days on ${r['2d'].pages} pages, at most ${r['2d'].most} visits on one`;
});

await test('a click in a long view goes into that stretch', async () => {
  const r = await ev(`
    await __t.mode('month');
    const open = __t.all('.period-open').at(-1), wanted = [open.dataset.openFrom, open.dataset.openTo];
    open.click(); await __t.wait(900);
    const mode = __t.q('[data-timeline-mode].active').textContent;
    const got = [__t.q('#date-from').value, __t.q('#date-to').value], cards = __t.all('.period-card').length;
    await __t.click('[data-range-all]');
    return { wanted, got, mode, cards };
  `);
  assert(String(r.wanted) === String(r.got) && r.mode === 'Day' && r.cards > 0, JSON.stringify(r));
  return `${r.got.join(' to ')}, ${r.cards} day cards`;
});

await test('every item sits whole in a cell of its own', async () => {
  // The user, 2026-12-30: "Items don't seem to be in cells fully". Lines ran through weeks and the end weeks were cut.
  const r = await ev(`
    await __t.mode('all');
    const n = (e, a) => Number(e.getAttribute(a)), svg = __t.q('.long-chart svg[role=img]');
    const cells = [...svg.querySelectorAll('rect.cell, rect.total')].map(e => ({ x: n(e,'x'), y: n(e,'y'), r: n(e,'x') + n(e,'width'), b: n(e,'y') + n(e,'height') }));
    const lines = [...svg.querySelectorAll('.axis line'), ...__t.all('svg.era-layer .era-change')].map(e => ({ x: n(e,'x1'), r: n(e,'x2'), y: n(e,'y1'), b: n(e,'y2') }));
    const cut = lines.filter(l => cells.some(c => l.x === l.r ? l.x > c.x + 0.3 && l.x < c.r - 0.3 && l.y < c.b && l.b > c.y : l.y > c.y + 0.3 && l.y < c.b - 0.3 && l.x < c.r && l.r > c.x)).length;
    const widths = cells.map(c => Math.round((c.r - c.x) * devicePixelRatio));
    return { cells: cells.length, lines: lines.length, cut, narrow: Math.min(...widths), wide: Math.max(...widths) };
  `);
  assert(r.cells > 0 && r.cut === 0, `${r.cut} of ${r.lines} lines run through an item`);
  assert(r.wide - r.narrow <= 1, `cells are ${r.narrow} to ${r.wide} pixels wide`);
  return `${r.cells} items, ${r.lines} lines, ${r.narrow} to ${r.wide} pixels wide`;
});

await test('All goes into any stretch of time and stays, the other tabs keep theirs', async () => {
  // The user, 2026-12-30: "the view should change within that tab while keeping the other tabs for their own purposes".
  const r = await ev(`
    await __t.mode('month'); const cards = __t.all('.period-card').length;
    await __t.mode('all'); const out = { steps: [] };
    const now = () => ({ title: __t.q('.long-when h2').textContent, mode: __t.q('[data-timeline-mode].active').textContent, on: __t.q('.long-spans .active')?.textContent,
      columns: __t.all('.long-chart .between').length + 1, visits: __t.num(__t.q('.long-view header p').textContent.match(/([\\d,]+) visits?/)[1]), said: __t.q('#said-dates').textContent });
    const press = async (what) => { await __t.click(what, 1200); out.steps.push(now()); };
    const length = (name) => '.long-spans button:nth-child(' + (1 + __t.all('.long-spans button').findIndex(b => b.textContent === name)) + ')';
    const cell = async (e) => { const b = e.getBoundingClientRect(), at = { clientX: b.left + b.width / 2, clientY: b.top + b.height / 2, bubbles: true };
      __t.q('.long-chart').dispatchEvent(new MouseEvent('click', at)); await __t.wait(1200); };
    out.steps.push(now());
    // A week of the first site by a click on its cell, then out to its month and in again.
    await cell(__t.all('.long-chart rect.cell')[20]); out.steps.push(now());
    await press(length('1 month')); await press(length('1 week')); await press('.long-when button:nth-child(1)');
    await press(length('1 day'));
    const busy = __t.all('.long-chart rect.cell')[0]; await cell(busy);
    out.pages = __t.all('.long-pages .visit').length; out.head = __t.q('.long-pages header')?.textContent;
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); out.closed = !__t.q('.long-pages');
    await __t.mode('month'); out.cards = [cards, __t.all('.period-card').length];
    await __t.mode('all'); out.kept = now(); await press(length('Everything'));
    return out;
  `);
  const [all, week, month, again, before, day, back] = r.steps;
  assert(r.steps.concat(r.kept).every((step) => step.mode === 'All'), `left the All tab: ${JSON.stringify(r)}`);
  assert(week.on === '1 week' && week.columns === 168, `a week by the hour: ${JSON.stringify(week)}`);
  assert(month.on === '1 month' && month.columns >= 28 && month.columns <= 31, `a month by the day: ${JSON.stringify(month)}`);
  assert(again.title === week.title && again.visits === week.visits, `in again: ${again.title}, not ${week.title}`);
  assert(before.on === '1 week' && before.title !== week.title, JSON.stringify(before));
  assert(day.on === '1 day' && day.columns === 24 && r.pages > 0 && r.closed, JSON.stringify([day, r.pages, r.head]));
  assert(r.cards[0] === r.cards[1] && r.kept.title === day.title, `Month went from ${r.cards}, All to ${r.kept.title}`);
  assert(back.title === all.title && back.visits === all.visits, JSON.stringify(back));
  assert(week.said.includes(week.title) && before.visits >= day.visits, JSON.stringify([week.said, before.visits, day.visits]));
  return `${week.title}, ${month.title}, ${before.title}, ${day.title}: ${r.pages} pages in ${r.head}`;
});

await test('the bars are folded away behind the line', async () => {
  const r = await ev(`
    const seen = () => __t.q('.toolbar').checkVisibility(), out = [seen()];
    __t.q('#said').click(); out.push(seen());
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); out.push(seen());
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, cancelable: true })); out.push(seen(), document.activeElement.id);
    __t.q('#view').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); out.push(seen());
    return out;
  `);
  assert(String(r) === 'false,true,false,true,search,false', String(r));
  return 'click and Ctrl+F open them, Esc and a click on the history fold them';
});

await test('the dates are one click away in every mode that has them', async () => {
  // The user, 2026-12-30: "Date range: there's something missing in the UI, can't access".
  const r = await ev(`
    const row = () => __t.q('#range').checkVisibility(), button = __t.q('#said-dates'), top = () => Math.round(__t.q('#view').getBoundingClientRect().top), out = {};
    if (!row()) button.click();
    for (const m of ['all','year','month','week','day','2d','list']) { await __t.mode(m, 500); out[m] = row() && button.checkVisibility() && button.textContent.includes('visit'); }
    const open = top(); __t.q('#said').click(); const under = top(); __t.q('#view').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    out.stays = row(); button.click(); out.folded = !row(); out.kept = localStorage.getItem('dates-row'); out.pushed = open > top(); out.calm = open === under;
    __t.q('#said').click(); out.inAllBars = row(); out.close = Math.abs(__t.q('.toolbar').getBoundingClientRect().top - __t.q('.top-line').getBoundingClientRect().bottom) < 2; document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    button.click(); await __t.tab('sites'); out.sites = row(); await __t.tab('sources'); out.sources = !row() && !button.checkVisibility();
    await __t.tab('timeline'); await __t.mode('all'); return out;
  `);
  const { kept, ...all } = r;
  assert(kept === 'folded' && Object.values(all).every(Boolean), JSON.stringify(r));
  return 'open, fold and remember; under all bars the history stays where it was';
});

await test('the main browser of each era is on the axis, the strip and the cards', async () => {
  const r = await ev(`
    await __t.mode('all'); const names = () => __t.all('.era-layer text').map(t => t.textContent);
    const all = names(), strip = __t.all('.strip-era').length;
    const logos = __t.all('.era-layer image').length, lines = __t.all('.era-line').length, marks = __t.all('.long-head .era-change').length;
    const second = __t.all('.era-layer text')[1].getBoundingClientRect();
    const at = { clientX: second.left + 4, clientY: second.top + 6, bubbles: true };
    __t.q('.long-chart').dispatchEvent(new PointerEvent('pointermove', at));
    const tip = __t.q('#tip').innerText;
    __t.q('.long-chart').dispatchEvent(new MouseEvent('click', at)); await __t.wait(900);
    const picked = names(), dates = [__t.q('#date-from').value, __t.q('#date-to').value], mode = __t.q('[data-timeline-mode].active').textContent;
    // A search changes what is counted, not which browser was in use.
    __t.q('#search').value = 'youtube'; await __t.click('#run-search'); const searched = names();
    __t.q('#search').value = ''; await __t.click('#run-search'); await __t.click('[data-range-all]');
    await __t.mode('year'); const card = __t.q('.card-eras').textContent;
    return { all, strip, logos, lines, marks, tip, picked, dates, mode, searched, card };
  `);
  assert(r.all.length >= 2 && r.strip >= r.all.length, JSON.stringify(r));
  // A line along each era, and at each change a dashed mark with the logo on it.
  assert(r.lines === r.strip && r.logos === r.strip && r.marks === r.strip - 1, JSON.stringify(r));
  assert(r.tip.startsWith(r.all[1]) && String(r.picked) === r.all[1] && r.mode === 'All', JSON.stringify(r));
  assert(String(r.searched) === String(r.picked), `a search moved the eras: ${r.searched}`);
  assert(r.card.split(' → ').every((name) => r.all.includes(name)), r.card);
  return `${r.all.join(', ')}; ${r.all[1]} ${r.dates.join(' to ')}`;
});

await test('a typed date must be a date', async () => {
  const r = await ev(`
    await __t.mode('all');
    const field = __t.q('#date-from'); field.value = '2026-02-30'; field.dispatchEvent(new Event('change',{bubbles:true}));
    await __t.wait(300);
    const bad = field.classList.contains('bad') && __t.q('#date-from') === field;
    await __t.dates('2026-03', '2026-03');
    const out = { bad, from: __t.q('#date-from').value, to: __t.q('#date-to').value };
    await __t.click('[data-range-all]'); return out;
  `);
  assert(r.bad && r.from === '2026-03-01' && r.to === '2026-03-31', JSON.stringify(r));
  return 'refused 2026-02-30, took 2026-03 as the month';
});

console.log('\n== Other tabs / layout ==');
await test('every tab renders', async () => {
  const r = await ev(`
    const out = {};
    for (const t of ['timeline','saved','sites','sources','agent','interface']) {
      await __t.tab(t); out[t] = __t.q('#view').children.length > 0;
    }
    return out;
  `);
  const bad = Object.entries(r).filter(([, ok]) => !ok).map(([t]) => t);
  assert(bad.length === 0, `empty: ${bad.join(', ')}`);
  return Object.keys(r).join(', ');
});

await test('no horizontal page scroll at the minimum window width', async () => {
  const r = await ev(`
    await __t.tab('sites');
    const doc = document.documentElement;
    return { scrollW: doc.scrollWidth, clientW: doc.clientWidth,
             body: document.body.scrollWidth };
  `);
  assert(r.scrollW <= r.clientW + 1, `page scrolls horizontally: ${r.scrollW} > ${r.clientW}`);
  return `${r.clientW}px viewport, no overflow`;
});

await test('page detail opens from a timeline dot', async () => {
  const r = await ev(`
    await __t.tab('timeline'); await __t.mode('2d');
    const dot = __t.q('.visit-dot'); if (!dot) return { skipped: true };
    dot.click(); await __t.wait(1400);
    return { title: __t.q('#detail-view h2')?.textContent?.slice(0,50) || null,
             hasControls: !!__t.q('#pin-page') };
  `);
  assert(r.title, 'detail pane showed no title');
  assert(r.hasControls, 'detail pane has no pin control');
  return r.title;
});

console.log('\n== Curated layer round trip (write path) ==');
await test('pin/tag/note saves, surfaces, and can be undone', async () => {
  const r = await ev(`
    await __t.tab('timeline'); await __t.mode('2d');
    __t.q('.visit-dot').click(); await __t.wait(1400);
    const title = __t.q('#detail-view h2')?.textContent || '';

    // Write
    __t.q('#pin-page').checked = true;
    __t.q('#tags').value = 'zz-selftest';
    __t.q('#note').value = 'temporary selftest note';
    const save = __t.q('#save-meta');
    if (!save) return { error: 'no save button in the detail pane' };
    save.click(); await __t.wait(1800);

    // Read back from a fresh detail load
    await __t.tab('saved');
    const savedCount = __t.all('.saved-card, .saved-item, article').length;
    const savedText = __t.q('#view').textContent;

    return { title: title.slice(0,40), savedCount, hasTag: savedText.includes('zz-selftest'),
             hasNote: savedText.includes('temporary selftest note') };
  `);
  if (r.error) throw new Error(r.error);
  assert(r.hasTag, 'the tag did not appear on the Saved Context tab');
  assert(r.hasNote, 'the note did not appear on the Saved Context tab');
  return `saved and visible ("${r.title}")`;
});

await test('the pin reaches the agent manifest', async () => {
  // Force a manifest rewrite, then read it off disk via the app's own report.
  const r = await ev(`
    await __t.tab('agent');
    await __t.click('#compact-agents', 2000);
    await __t.wait(600);
    return __t.q('#status').textContent;
  `);
  const manifest = JSON.parse(fs.readFileSync(
    process.env.APPDATA + '\\\\com.slaur.chromium-history-timeline\\\\agent-status.json', 'utf8'));
  assert(manifest.curated.pinned >= 1, `manifest reports pinned=${manifest.curated.pinned}`);
  assert(manifest.curated.tagged >= 1, `manifest reports tagged=${manifest.curated.tagged}`);
  assert(manifest.curated.noted >= 1, `manifest reports noted=${manifest.curated.noted}`);
  return `pinned ${manifest.curated.pinned}, tagged ${manifest.curated.tagged}, noted ${manifest.curated.noted}`;
});

await test('the Sites saved-only filter now finds something', async () => {
  const r = await ev(`
    await __t.tab('sites'); await __t.click('#site-reset', 1500);
    __t.q('#site-saved-only').checked = true;
    __t.q('#site-saved-only').dispatchEvent(new Event('change',{bubbles:true}));
    await __t.wait(900);
    const count = __t.q('.sites-count').textContent;
    const rows = __t.all('.site-group').length;
    __t.q('#site-saved-only').checked = false;
    __t.q('#site-saved-only').dispatchEvent(new Event('change',{bubbles:true}));
    await __t.wait(700);
    return { count, rows };
  `);
  assert(r.rows > 0, `saved-only showed no groups (${r.count})`);
  return r.count;
});

await test('undo restores the empty curated layer', async () => {
  const r = await ev(`
    await __t.tab('saved');
    const link = __t.q('[data-page]');
    if (link) { link.click(); await __t.wait(1400); }
    if (!__t.q('#pin-page')) return { error: 'detail pane did not open from Saved' };
    __t.q('#pin-page').checked = false;
    __t.q('#tags').value = '';
    __t.q('#note').value = '';
    const save = __t.q('#save-meta');
    save.click(); await __t.wait(1800);
    await __t.tab('agent');
    await __t.click('#compact-agents', 2000);
    return { ok: true };
  `);
  if (r.error) throw new Error(r.error);
  const manifest = JSON.parse(fs.readFileSync(
    process.env.APPDATA + '\\\\com.slaur.chromium-history-timeline\\\\agent-status.json', 'utf8'));
  const { pinned, tagged, noted } = manifest.curated;
  assert(pinned === 0 && tagged === 0 && noted === 0,
    `curated layer not clean after undo: pinned ${pinned}, tagged ${tagged}, noted ${noted}`);
  return 'restored to 0/0/0';
});

console.log('\n== Console errors ==');
await test('no uncaught errors during the run', async () => {
  const r = await ev(`return window.__errors ? window.__errors.length : 0;`);
  assert(r === 0, `${r} errors captured`);
  return 'clean';
});

ws.close();
const summary = { total: results.length, passed: results.length - failures, failed: failures };
console.log(`\n===== ${summary.passed}/${summary.total} passed, ${summary.failed} failed =====`);
fs.writeFileSync(new URL('./ui-test-results.json', import.meta.url), JSON.stringify({ summary, results }, null, 2));
process.exit(failures ? 1 : 0);
