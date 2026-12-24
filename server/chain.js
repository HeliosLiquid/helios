// Follows the contract's events and keeps every request, position and result in memory. Nothing here can move money.
import { ethers } from 'ethers';
import { cfg, num } from './config.js';
import { HOUSE_ABI, ERC20_ABI } from '../client/abi.js';
export const live = !!cfg.house;
const mk = (u) => new ethers.JsonRpcProvider(u, cfg.chainId, { staticNetwork: true, batchMaxCount: 20, cacheTimeout: -1 });
const all = cfg.rpcs.map(mk); let at = 0; export const provider = () => all[at];
export const iface = new ethers.Interface(HOUSE_ABI);
export const house = (p = provider()) => new ethers.Contract(cfg.house, HOUSE_ABI, p);
export const S = { block: 0, head: 0, ready: false, orders: new Map(), positions: new Map(), closed: [], tape: [], pool: {}, traders: new Map() };
const subs = new Set(); export const onChain = (f) => subs.add(f); const tell = (k, d) => { for (const f of subs) f(k, d); };
const n6 = (v) => Number(v) / 1e6, n8 = (v) => Number(v) / 1e8, times = new Map();
async function timeOf(b) { if (!times.has(b)) { times.set(b, (await provider().getBlock(b))?.timestamp || Math.floor(Date.now() / 1000)); if (times.size > 5000) times.delete(times.keys().next().value); } return times.get(b); }
const trim = (a, n) => { if (a.length > n) a.splice(0, a.length - n); };
async function apply(log) {
  let e; try { e = iface.parseLog(log); } catch { return; } if (!e) return; const a = e.args, id = Number(a.id ?? 0);
  if (!['Requested', 'Cancelled', 'Opened', 'Closed'].includes(e.name)) return;
  const time = await timeOf(log.blockNumber), base = { id, trader: a.trader, tx: log.transactionHash, time };
  if (e.name === 'Requested') { const o = { ...base, market: Number(a.market), isClose: a.isClose, isLong: a.isLong, lev: Number(a.lev), collateral: n6(a.collateral), bound: n8(a.bound), positionId: Number(a.positionId) }; S.orders.set(id, o); if (o.isClose) { const p = S.positions.get(o.positionId); if (p) p.closeOrder = id; } tell('order', o); }
  if (e.name === 'Cancelled') { const o = S.orders.get(id); S.orders.delete(id); const p = S.positions.get(Number(a.positionId)); if (p && p.closeOrder === id) p.closeOrder = 0; tell('cancel', { ...base, reason: Number(a.reason), isClose: !!o?.isClose, market: o?.market }); }
  if (e.name === 'Opened') { S.orders.delete(Number(a.orderId)); const p = { ...base, orderId: Number(a.orderId), market: Number(a.market), isLong: a.isLong, lev: Number(a.lev), collateral: n6(a.collateral), margin: n6(a.margin), size: n6(a.size), entry: n8(a.entry), termsId: Number(a.termsId), openedAt: time, closeOrder: 0 }; S.positions.set(id, p); S.tape.push({ k: 'open', ...p }); trim(S.tape, 400); tell('open', p); }
  if (e.name === 'Closed') {
    const p = S.positions.get(id) || {}; S.positions.delete(id); if (p.closeOrder) S.orders.delete(p.closeOrder);
    const c = { ...p, ...base, openedAt: p.openedAt, market: Number(a.market), kind: Number(a.kind), exit: n8(a.price), collateral: n6(a.collateral), payout: n6(a.payout), rebate: n6(a.rebate) }; c.pnl = c.payout - c.collateral;
    S.closed.push(c); trim(S.closed, 200000); S.tape.push({ k: 'close', ...c }); trim(S.tape, 400); tell('close', c);
  }
}
const SPAN = num('LOG_RANGE', 1000); let busy = false, fails = 0;
async function follow() {
  if (busy) return; busy = true;
  try {
    S.head = await provider().getBlockNumber(); let moved = false;
    while (S.block < S.head) { const to = Math.min(S.head, S.block + SPAN), logs = await provider().getLogs({ address: cfg.house, fromBlock: S.block + 1, toBlock: to }); for (const l of logs) await apply(l); S.block = to; moved ||= logs.length > 0; if (to < S.head) await new Promise((r) => setTimeout(r, 120)); }
    if (moved || !S.pool.at || Date.now() - S.pool.at > 15000) await readPool(); S.ready = true; fails = 0;
  } catch (e) { if (++fails % 5 === 1) console.log('[chain]', e.shortMessage || e.message); at = (at + 1) % all.length; }
  busy = false;
}
async function readPool() { const h = house(), [pool, reserved, shares, fees, paused, owes, bal] = await Promise.all([h.pool(), h.reserved(), h.totalShares(), h.treasuryFees(), h.paused(), h.obligations(), new ethers.Contract(cfg.usdc, ERC20_ABI, provider()).balanceOf(cfg.house)]);
  S.pool = { pool: n6(pool), reserved: n6(reserved), free: n6(pool - reserved), price: shares > 0n ? (Number(pool + 1n) * 1000) / Number(shares + 1000n) : 1, fees: n6(fees), paused, owes: n6(owes), holds: n6(bal), at: Date.now() }; tell('pool', S.pool); }
export function startChain(every = num('POLL_MS', 1000)) { if (!live) return; S.block = Math.max(0, cfg.block - 1); follow(); setInterval(follow, every); }

const WIN = { '24h': 86400, '7d': 604800, all: Infinity };
/** Traders by realised profit over a window. */
export function ranks(win = '24h', by = 'pnl') {
  const since = Date.now() / 1000 - (WIN[win] || WIN['24h']), m = new Map();
  for (let i = S.closed.length - 1; i >= 0; i--) { const c = S.closed[i]; if (c.time < since) break; const r = m.get(c.trader) || { trader: c.trader, pnl: 0, size: 0, trades: 0, wins: 0 }; r.pnl += c.pnl + c.rebate; r.size += c.size || 0; r.trades++; if (c.pnl > 0) r.wins++; m.set(c.trader, r); }
  return [...m.values()].sort((a, b) => b[by] - a[by]);
}
