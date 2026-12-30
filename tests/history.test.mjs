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
