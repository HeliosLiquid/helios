import assert from 'node:assert/strict';
import { quote, worth, levels } from '../client/terms.js';
import { MARKETS, isOpen, nextChange } from '../client/markets.js';
let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; }, near = (a, b, e = 1e-9) => Math.abs(a - b) <= e * Math.max(1, Math.abs(b));
for (const isLong of [true, false]) for (const lev of [500, 750, 1000]) for (const px of [0.05, 1566.15, 48040.5]) {
  const q = quote({ px, isLong, lev, collateral: 100 }), p = { isLong, lev, collateral: 100, margin: q.margin, size: q.size, entry: q.entry, openedAt: Date.now() / 1000 };
  ok(near(worth(p, q.liq).equity, q.margin * 0.08, 1e-6), 'liquidation price'); ok(near(worth(p, q.cap).equity, 2500, 1e-6), 'cap price'); ok(near(worth(p, q.even).equity, 100, 1e-6), 'break even');
  const l = levels(p); ok(near(l.liq, q.liq) && near(l.cap, q.cap), 'levels agree with the ticket'); ok(isLong ? q.liq < px && px < q.even && q.even < q.cap : q.liq > px && px > q.even && q.even > q.cap, 'order');
}
const at = (s) => Date.parse(s);
ok(!isOpen('us', at('2026-12-24T14:29:00Z')) && isOpen('us', at('2026-12-24T14:30:00Z')) && !isOpen('us', at('2026-12-24T18:00:00Z')), 'Christmas Eve is a half day'); ok(!isOpen('us', at('2026-12-25T16:00:00Z')), 'Christmas'); ok(isOpen('us', at('2027-07-06T13:30:00Z')), 'summer time');
ok(!isOpen('cme', at('2027-01-09T16:00:00Z')) && !isOpen('cme', at('2027-01-10T22:59:00Z')) && isOpen('cme', at('2027-01-10T23:00:00Z')) && !isOpen('cme', at('2027-01-11T22:30:00Z')), 'futures week'); ok(isOpen(null), 'crypto');
ok(nextChange('us', at('2026-12-24T18:30:00Z')) === at('2026-12-28T14:30:00Z'), 'next open after Christmas'); ok(new Set(MARKETS.map((m) => m.sym)).size === 27, '27 markets');
console.log(`unit: ${n} checks passed`);
