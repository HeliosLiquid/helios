// Practice: 10,000 to trade with in this browser, at the live price and under the contract's own terms.
import { quote, worth } from '/terms.js'; import { store } from '/ui.js';
const blank = () => ({ cash: 10000, next: 1, positions: [], orders: [], history: [] });
export const P = store.get('practice', null) || blank(); const save = () => store.set('practice', P); let tell = () => {}; export const onPractice = (f) => (tell = f);
export const reset = () => { Object.assign(P, blank()); save(); tell('reset'); };
export function open(o) { if (o.col > P.cash) throw new Error('Not enough practice USDC.'); P.cash -= o.col; P.orders.push({ id: P.next++, market: o.m, isLong: o.isLong, lev: o.lev, collateral: o.col, bound: o.bound, time: Date.now() / 1000 }); save(); tell('order'); }
export function close(id, bound) { const p = P.positions.find((x) => x.id === id); if (!p || p.closing) return; if (Date.now() / 1000 - p.openedAt < 15) throw new Error('A position can be closed 15 seconds after it opened.'); p.closing = { at: Date.now() / 1000, bound }; save(); tell('order'); }
function end(p, px, kind) { const w = worth(p, px), pay = kind === 1 ? 0 : w.payout, rebate = Math.max(0, p.collateral - pay) * 0.05, c = { ...p, kind, exit: px, payout: pay, rebate, pnl: pay - p.collateral, time: Date.now() / 1000 }; delete c.closing; P.cash += pay + rebate; P.positions = P.positions.filter((x) => x !== p); P.history.unshift(c); P.history.length = Math.min(P.history.length, 100); save(); tell('close', c); }
/** Called with every price: fills what has waited a second, then liquidates and pays out as the keeper would. */
export function step(prices) {
  const now = Date.now() / 1000;
  for (const o of [...P.orders]) { const px = prices[o.market]; if (!px || now - o.time < 1) continue; const q = quote({ px, isLong: o.isLong, lev: o.lev, collateral: o.collateral }); P.orders = P.orders.filter((x) => x !== o);
    if (o.isLong ? q.entry > o.bound : q.entry < o.bound) { P.cash += o.collateral; save(); tell('cancel', { reason: 1 }); continue; }
    P.positions.push({ id: o.id, market: o.market, isLong: o.isLong, lev: o.lev, collateral: o.collateral, margin: q.margin, size: q.size, entry: q.entry, openedAt: now }); save(); tell('open', P.positions.at(-1)); }
  for (const p of [...P.positions]) { const px = prices[p.market]; if (!px) continue; const s = worth(p, px).state; if (s === 'liq') end(p, px, 1); else if (s === 'cap') end(p, px, 2); else if (p.closing && now - p.closing.at >= 1) { const b = p.closing.bound; if (p.isLong ? px < b : px > b) { delete p.closing; save(); tell('cancel', { reason: 1, isClose: true }); } else end(p, px, 0); } }
}
