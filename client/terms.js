// The arithmetic of a position, shared by the page, the server and the tests. It mirrors House.sol.
export const TERMS = { feePpm: 100, spreadPpm: 50, borrowPpmHour: 20, entryTaxBps: 10, winTaxBps: 10, maintenanceBps: 800, rebateBps: 500, treasuryFeeBps: 2000, capX: 25 };

/** Everything a ticket needs to show for `collateral` dollars at `lev` and market price `px`. */
export function quote({ px, isLong, lev, collateral, t = TERMS }) {
  const dir = isLong ? 1 : -1, s = t.spreadPpm / 1e6, size = collateral * lev, fee = size * t.feePpm / 1e6, tax = collateral * t.entryTaxBps / 1e4, margin = collateral - fee - tax;
  const entry = px * (1 + dir * s);
  // market price at which the position is worth `v`: undo the exit spread as well
  const at = (v) => entry * (1 + dir * (v - margin) / size) / (1 - dir * s);
  const max = collateral * t.capX, winTax = (max - collateral) * t.winTaxBps / 1e4;
  return { size, fee, tax, margin, entry, liq: at(margin * t.maintenanceBps / 1e4), cap: at(max), even: at(collateral), max: max - winTax, winTax, rebate: collateral * t.rebateBps / 1e4, room: max - margin };
}
/** Worth of an open position in dollars at market price `px`: { equity, payout, state }. */
export function worth(p, px, now = Date.now(), t = TERMS) {
  const dir = p.isLong ? 1 : -1, exit = px * (1 - dir * t.spreadPpm / 1e6), hours = Math.max(0, Math.floor((now / 1000 - p.openedAt) / 3600));
  const equity = p.margin + dir * p.size * (exit - p.entry) / p.entry - p.size * t.borrowPpmHour * hours / 1e6, max = p.collateral * t.capX;
  const gross = Math.min(max, Math.max(0, equity)), payout = gross - Math.max(0, gross - p.collateral) * t.winTaxBps / 1e4;
  return { equity, payout, pnl: payout - p.collateral, state: equity <= p.margin * t.maintenanceBps / 1e4 ? 'liq' : equity >= max ? 'cap' : 'ok' };
}
/** Prices where an open position is liquidated and where it reaches its largest payout. */
export function levels(p, now = Date.now(), t = TERMS) {
  const dir = p.isLong ? 1 : -1, s = t.spreadPpm / 1e6, borrow = p.size * t.borrowPpmHour * Math.max(0, Math.floor((now / 1000 - p.openedAt) / 3600)) / 1e6;
  const at = (v) => p.entry * (1 + dir * (v + borrow - p.margin) / p.size) / (1 - dir * s);
  return { liq: at(p.margin * t.maintenanceBps / 1e4), cap: at(p.collateral * t.capX) };
}
