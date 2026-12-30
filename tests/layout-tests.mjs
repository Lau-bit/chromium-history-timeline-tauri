// Layout tests at the app's configured minimum window size and above.
// tauri.conf.json declares minWidth 1120 / minHeight 680.
import { execFileSync } from 'node:child_process';

const port = process.env.CDP_PORT || '9401';
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const page = list.find((t) => t.type === 'page' && t.title.includes('Chromium History'));
const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0; const pending = new Map();
ws.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } });
await new Promise((r) => ws.addEventListener('open', r));
const send = (method, params = {}) => { const mid = ++id; return new Promise((r) => { pending.set(mid, r); ws.send(JSON.stringify({ id: mid, method, params })); }); };
const ev = async (expr) => {
  const res = await send('Runtime.evaluate', { expression: `(async()=>{${expr}})()`, awaitPromise: true, returnByValue: true });
  if (res.result?.exceptionDetails) throw new Error(res.result.exceptionDetails.exception?.description || 'eval failed');
  return res.result?.result?.value;
};

let failures = 0;
const report = (name, ok, detail) => {
  if (!ok) failures++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
};

// 1440x900 is the size the window opens in. SIZES=1120x680,1280x800 runs only those, to split a run.
const SIZES = (process.env.SIZES || '1120x680,1280x800,1440x900,1920x1080').split(',').map((size) => size.split('x').map(Number));
const TABS = ['timeline all', 'timeline year', 'timeline month', 'timeline 2d', 'saved', 'sites', 'sources', 'agent', 'interface'];

for (const [width, height] of SIZES) {
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await new Promise((r) => setTimeout(r, 600));
  console.log(`\n== ${width}x${height} ==`);

  for (const tab of TABS) {
    const r = await ev(`
      document.querySelector('[data-tab="${tab.split(' ')[0]}"]').click();
      ${tab.includes(' ') ? `await new Promise(r=>setTimeout(r,500)); document.querySelector('[data-timeline-mode="${tab.split(' ')[1]}"]').click();` : ''}
      await new Promise(r=>setTimeout(r,1400));
      const doc = document.documentElement;
      // Any element sticking out past the viewport's right edge.
      const bleeding = [...document.querySelectorAll('#view *')].filter(el => {
        const b = el.getBoundingClientRect();
        return b.width > 0 && b.right > doc.clientWidth + 1;
      }).slice(0, 3).map(el => el.className || el.tagName);
      return {
        docScrollW: doc.scrollWidth, clientW: doc.clientWidth,
        rendered: document.querySelector('#view').children.length,
        bleeding,
      };
    `);
    const noHScroll = r.docScrollW <= r.clientW + 1;
    const rendered = r.rendered > 0;
    const clean = r.bleeding.length === 0;
    report(`${tab}: renders, no page h-scroll, nothing bleeding right`,
      noHScroll && rendered && clean,
      !rendered ? 'rendered nothing'
        : !noHScroll ? `page scrolls: ${r.docScrollW} > ${r.clientW}`
        : !clean ? `overflows: ${r.bleeding.join(', ')}`
        : `${r.clientW}px`);
  }
}

// Sites controls specifically: they are a dense auto-fit grid.
await send('Emulation.setDeviceMetricsOverride', { width: 1120, height: 680, deviceScaleFactor: 1, mobile: false });
await new Promise((r) => setTimeout(r, 500));
const controls = await ev(`
  document.querySelector('[data-tab="sites"]').click();
  await new Promise(r=>setTimeout(r,1600));
  const wrap = document.querySelector('.sites-controls');
  const kids = [...wrap.children];
  const w = wrap.getBoundingClientRect();
  const clipped = kids.filter(k => { const b=k.getBoundingClientRect(); return b.right > w.right + 1 || b.left < w.left - 1; })
                      .map(k => k.id || k.className);
  // A select whose text is wider than its box shows a truncated label.
  const selects = [...wrap.querySelectorAll('select')].map(s => ({
    id: s.id, boxW: Math.round(s.getBoundingClientRect().width), scrollW: s.scrollWidth,
  }));
  return { clipped, selects };
`);
console.log('\n== Sites controls at minimum width ==');
report('no control escapes the controls grid', controls.clipped.length === 0, controls.clipped.join(', ') || 'all inside');
const tight = controls.selects.filter((s) => s.scrollW > s.boxW + 2);
report('no select label is clipped', tight.length === 0,
  tight.length ? tight.map((s) => `${s.id} ${s.scrollW}>${s.boxW}`).join(', ') : `${controls.selects.length} selects fit`);

await send('Emulation.clearDeviceMetricsOverride');
ws.close();
console.log(`\n===== layout: ${failures ? `${failures} FAILED` : 'all passed'} =====`);
process.exit(failures ? 1 : 0);
