// The date and period logic, without the app:  node --test tests/history.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import * as h from '../src/history.js';

const day = (name, visits, sites = [[0, visits]], extra = {}) => {
  const hours = Array(24).fill(0); hours[12] = visits;
  return { day: name, visits, pages: 1, firstMs: 1, lastMs: 2, hours, categories: [0, visits, 0, 0, 0, 0], sites, ...extra };
};

test('a date field takes days, months and years, in both orders', () => {
  for (const [typed, from, to] of [
    ['2026-07-01', '2026-07-01', '2026-07-01'], ['2026-7-1', '2026-07-01', '2026-07-01'], ['1.7.2026', '2026-07-01', '2026-07-01'],
    ['2026-02', '2026-02-01', '2026-02-28'], ['2.2028', '2028-02-01', '2028-02-29'], ['2026', '2026-01-01', '2026-12-31'], ['  ', '', ''],
  ]) assert.deepEqual([h.parseDay(typed), h.parseDay(typed, true)], [from, to], typed);
  for (const wrong of ['2026-02-30', '2026-13', '31.4.2026', 'yesterday', '26', '7/1/2026', '2026-00-10', '2026-01-00']) assert.equal(h.parseDay(wrong), null, wrong);
});

test('weeks start on Monday and run over the turn of the year', () => {
  assert.equal(h.periodOf('2027-01-03', 'week'), '2026-12-28');
  assert.deepEqual(h.periodRange('2026-12-28', 'week'), { from: '2026-12-28', to: '2027-01-03' });
  assert.deepEqual(h.periodRange('2028-02', 'month'), { from: '2028-02-01', to: '2028-02-29' });
  assert.equal(h.dayCount('2026-03-28', '2026-03-30'), 3, 'the day the clocks change counts as one');
});

test('periods add up days and take distinct pages from the overview', () => {
  const overview = {
    domains: ['a.fi', 'm.a.fi'], days: [day('2026-01-31', 2), day('2026-02-01', 3, [[1, 2], [0, 1]]), day('2027-02-01', 4)],
    weekPages: {}, monthPages: { '2026-01': 1, '2026-02': 2, '2027-02': 1 }, yearPages: { 2026: 2, 2027: 1 },
  };
  const months = h.periods(overview, 'month');
  assert.deepEqual(months.map((m) => [m.key, m.visits, m.pages]), [['2027-02', 4, 1], ['2026-02', 3, 2], ['2026-01', 2, 1]]);
  assert.deepEqual(h.ranked(months[1].sites), [['m.a.fi', 2], ['a.fi', 1]]);
  const [, first] = h.periods(overview, 'year');
  assert.deepEqual([first.visits, first.months[0], first.months[1], first.activeDays], [5, 2, 3, 2]);
});

test('buckets leave no hole, stop at the ends and group by root domain', () => {
  const overview = { domains: ['a.fi', 'm.a.fi', '127.0.0.1'], days: [day('2026-01-07', 2, [[0, 1], [1, 1]]), day('2026-01-28', 5, [[2, 5]])] };
  const weeks = h.buckets(overview, '2026-01-07', '2026-01-29', 'week');
  assert.deepEqual(weeks.map((w) => [w.from, w.to, w.visits]), [
    ['2026-01-07', '2026-01-11', 2], ['2026-01-12', '2026-01-18', 0], ['2026-01-19', '2026-01-25', 0], ['2026-01-26', '2026-01-29', 5]]);
  assert.deepEqual([...weeks[0].sites], [['a.fi', 2]]);
  assert.deepEqual([...weeks[3].sites], [['127.0.0.1', 5]]);
  assert.equal(h.buckets(overview, '2026-01-20', '2026-01-28', 'day').length, 9, 'days outside the range are left out');
});

test('the unit follows the room there is', () => {
  assert.deepEqual([h.unitFor(200, 1200), h.unitFor(1000, 1200), h.unitFor(4000, 1200)], ['day', 'week', 'month']);
});

test('levels are ordered and nothing is 0', () => {
  const { cuts, of } = h.levels([0, 1, 1, 2, 3, 5, 8, 13, 21, 200]);
  assert.deepEqual(cuts, [...new Set(cuts)].sort((a, b) => a - b));
  assert.equal(of(0), 0); assert.equal(of(1), 1); assert.equal(of(200), cuts.length);
  assert.deepEqual(h.levels([]).cuts, [1]);
});

test('paging through whole days and back lands on the same pages', () => {
  const days = Array.from({ length: 60 }, (_, i) => ({ visits: [40, 2996, 700, 900, 5][i % 5] }));
  const starts = [];
  for (let at = 0; at < days.length; at = h.pageEnd(days, at)) starts.push(at);
  assert.ok(starts.length > 1);
  for (const start of starts) {
    const page = days.slice(start, h.pageEnd(days, start));
    assert.ok(page.length === 1 || page.reduce((sum, d) => sum + d.visits, 0) <= h.PAGE_VISITS);
  }
  let at = days.length;
  while (at > 0) { const start = h.pageStart(days, at); assert.ok(start < at); at = start; }
  assert.equal(h.pageEnd([], 0), 0);
});

test('every column is a whole cell and nothing starts inside one', () => {
  // 11 January 2026 is a Sunday and 30 December a Wednesday: both end weeks are cut.
  const overview = { days: [{ day: '2026-01-11', visits: 1, hours: [], categories: [], sites: [] }], domains: [] };
  const parts = h.buckets(overview, '2026-01-11', '2026-12-30', 'week');
  assert.deepEqual([parts[0].from, parts[0].to, parts.at(-1).from, parts.at(-1).to], ['2026-01-11', '2026-01-11', '2026-12-28', '2026-12-30']);
  for (const dots of [1, 1.25, 1.5, 2]) {
    const { boxes, xOf, find } = h.columns(parts, 206, 1330, dots);
    const widths = boxes.map((box) => Math.round(box.width * dots));
    assert.ok(Math.max(...widths) - Math.min(...widths) <= 1, `widths ${Math.min(...widths)} to ${Math.max(...widths)}`);
    for (const { x, width } of boxes) for (const edge of [x, x + width]) assert.ok(Math.abs(edge * dots - Math.round(edge * dots)) < 1e-6, `${edge} is between two pixels`);
    for (let day = '2026-01-11'; day <= '2026-12-31'; day = h.addDays(day, 1)) {
      const at = xOf(day);
      assert.ok(!boxes.some((box) => at > box.x + 1e-6 && at < box.x + box.width - 1e-6), `${day} at ${at} is inside a cell`);
    }
    assert.deepEqual(boxes.map((box) => find(box.x + box.width / 2)), boxes.map((_, index) => index));
  }
  // The 1st of April 2026 is a Wednesday: most of that week is April. The 1st of August is a Saturday: July's.
  const { boxes, xOf } = h.columns(parts, 0, 510);
  const start = (day) => boxes.findIndex((box) => box.x >= xOf(day));
  assert.equal(parts[start('2026-04-01')].from, '2026-03-30');
  assert.equal(parts[start('2026-08-01')].from, '2026-08-03');
});

test('a few days by the hour: every visit in its hour, every day at its place', () => {
  const visit = (day, time, domain) => ({ day, visitTime: `${day} ${time}`, domain });
  const parts = h.hourBuckets([visit('2026-08-03', '00:10', 'mail.a.com'), visit('2026-08-04', '23:59', 'a.com'), visit('2026-08-04', '23:01', 'b.com'), visit('2026-08-05', '10:00', 'a.com')], '2026-08-03', '2026-08-04');
  assert.equal(parts.length, 48);
  assert.deepEqual([parts[0].visits, parts[47].visits, parts.reduce((sum, part) => sum + part.visits, 0)], [1, 2, 3]);
  assert.deepEqual([...parts[47].sites], [['a.com', 1], ['b.com', 1]]);
  const { edgeOf, xAt } = h.columns(parts, 0, 480);
  assert.deepEqual([edgeOf('2026-08-03'), edgeOf('2026-08-04'), edgeOf('2026-08-05'), xAt(48)], [0, 24, 48, 480]);
  assert.deepEqual(h.ticks(parts, edgeOf).map(({ name, edge }) => [name, edge]), [['Mon 3 Aug', 0], ['Tue 4 Aug', 24]]);
});

test('names along the axis stand for the dates they open', () => {
  const overview = { days: [{ day: '2026-01-01', visits: 1, hours: [], categories: [], sites: [] }], domains: [] };
  const names = (from, to, unit) => { const parts = h.buckets(overview, from, to, unit); return h.ticks(parts, h.columns(parts, 0, 1000).edgeOf); };
  const year = names('2026-01-11', '2026-12-30', 'week');
  assert.deepEqual([year.length, year[0].name, year[0].from, year[0].to, year.at(-1).to], [12, 'Jan 2026', '2026-01-11', '2026-01-31', '2026-12-30']);
  const month = names('2026-08-01', '2026-08-31', 'day');
  assert.deepEqual([month.length, month[0].name, month[2].name, month.filter((mark) => mark.strong).length], [31, '1 Aug', '3', 5]);
  const quarter = names('2026-07-01', '2026-09-30', 'day');
  assert.deepEqual(quarter.filter((mark) => mark.main).map((mark) => mark.name), ['Jul 2026', 'Aug', 'Sep']);
  assert.deepEqual([quarter.at(-1).name, quarter.at(-1).from, quarter.at(-1).to], ['28', '2026-09-28', '2026-09-30']);
});

test('stretches: lengths around a day, steps to both sides, ends of the history', () => {
  const [first, last] = ['2026-01-11', '2026-12-30'];
  const all = h.spans(first, last, first, last);
  // The only year there is would be the same as everything.
  assert.deepEqual(all.choices.map((one) => one.name), ['Everything', '3 months', '1 month', '1 week', '1 day']);
  assert.deepEqual([all.choices[0].on, all.before, all.after], [true, null, null]);
  assert.deepEqual([all.choices[3].from, all.choices[3].to], ['2026-12-28', last]);
  const week = h.spans(first, last, '2026-08-03', '2026-08-09');
  assert.equal(week.choices.find((one) => one.on).name, '1 week');
  assert.deepEqual([week.before, week.after], [{ from: '2026-07-27', to: '2026-08-02' }, { from: '2026-08-10', to: '2026-08-16' }]);
  assert.deepEqual(week.choices.filter((one) => ['1 month', '3 months'].includes(one.name)).map(({ from, to }) => [from, to]), [['2026-07-01', '2026-09-30'], ['2026-08-01', '2026-08-31']]);
  // Out to a month and in again leads back to the same week.
  assert.equal(h.spans(first, last, '2026-08-01', '2026-08-31', '2026-08-03').choices.find((one) => one.name === '1 week').from, '2026-08-03');
  // Any other stretch goes on by its own length; January is cut where the history starts.
  const free = h.spans(first, last, '2026-02-05', '2026-02-14');
  assert.deepEqual([free.choices.some((one) => one.on), free.before, free.after], [false, { from: '2026-01-26', to: '2026-02-04' }, { from: '2026-02-15', to: '2026-02-24' }]);
  assert.deepEqual(h.spans(first, last, '2026-02-01', '2026-02-28').before, { from: first, to: '2026-01-31' });
  assert.equal(h.spans(first, last, first, '2026-01-31').before, null);
  // Typed dates can lie outside the history: there is a way back, and none further out.
  const beyond = h.spans(first, last, '2099-01-01', '2099-01-10');
  assert.deepEqual([beyond.before, beyond.after, beyond.choices.at(-1).from], [{ from: '2026-12-21', to: last }, null, last]);
  assert.deepEqual(h.spans(first, last, '2020-01-01', '2020-01-10').after, { from: first, to: '2026-01-20' });
  assert.ok(h.spans('2025-03-01', last, '2026-08-03', '2026-08-03').choices.some((one) => one.name === '1 year' && one.from === '2026-01-01' && one.to === last));
});

test('eras follow the main browser and ignore a weekend in another', () => {
  const browsers = ['A', 'B', 'C'];
  const run = [...Array(20).fill([[0, 9], [1, 1]]), ...Array(2).fill([[1, 50]]), ...Array(10).fill([[0, 5]]), ...Array(9).fill([[1, 6], [0, 2]]), ...Array(6).fill([[2, 4]])];
  let name = '2025-12-31';
  const days = run.map((used) => { name = h.addDays(name, 1); return { day: name, visits: used.reduce((sum, [, n]) => sum + n, 0), browsers: used }; });
  const found = h.eras({ browsers, days });
  assert.deepEqual(found.map((era) => [era.browser, era.from, era.to]), [['A', '2026-01-01', '2026-02-01'], ['B', '2026-02-02', '2026-02-10'], ['C', '2026-02-11', '2026-02-16']]);
  assert.equal(found[1].share, 0.75);
  assert.deepEqual(h.erasBetween(found, '2026-02-05', '2026-02-12').map((era) => [era.browser, era.shownFrom, era.shownTo]), [['B', '2026-02-05', '2026-02-10'], ['C', '2026-02-11', '2026-02-12']]);
  // A day without any browsing belongs to the era before the change.
  const gap = h.eras({ browsers, days: days.filter((day) => day.day !== '2026-02-01') });
  assert.deepEqual([gap[0].to, gap[1].from], ['2026-02-01', '2026-02-02']);
  assert.deepEqual(h.eras({ browsers: [], days: [] }), []);
});
