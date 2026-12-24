// Fills requests at the first price seen after them, liquidates, and closes positions that reached their largest payout.
// One transaction at a time per position; requests go first, because a trader is waiting.
import { ethers } from 'ethers';
import { cfg } from './config.js';
import { S, provider, house, onChain } from './chain.js';
import { live as price } from './feed.js';
import { MARKETS, isOpen } from '../client/markets.js';
import { worth, TERMS } from '../client/terms.js';

const p8 = (p) => ethers.parseUnits(p.toFixed(8), 8), busy = new Set();
export const status = { on: false, address: '', last: 0, sent: 0, failed: 0 };
let signer, terms = new Map(), nonce = null, chain = Promise.resolve();
async function termsOf(id) { if (!terms.has(id)) { const t = await house().terms(id); terms.set(id, Object.fromEntries(Object.keys(TERMS).map((k) => [k, Number(t[k])]))); } return terms.get(id); }
/** Sends in order and lets several transactions wait for a block together. */
function send(key, fn, args) {
  if (busy.has(key)) return; busy.add(key);
  chain = chain.then(async () => {
    try {
      const h = house(signer.connect(provider())); if (nonce === null) nonce = await provider().getTransactionCount(status.address, 'latest');
      await h[fn].staticCall(...args); // a revert here costs nothing
      const tx = await h[fn](...args, { nonce, gasLimit: 900_000n }); nonce++; status.sent++; status.last = Date.now();
      provider().waitForTransaction(tx.hash, 1, 20000).then((r) => { if (!r || r.status !== 1) { status.failed++; nonce = null; } }, () => { nonce = null; }).finally(() => setTimeout(() => busy.delete(key), 1500));
    } catch (e) { nonce = null; const why = e.reason || e.shortMessage || e.message; if (!/price before request|price order/.test(why)) console.log('[keeper]', fn, args[0], why); setTimeout(() => busy.delete(key), 250); }
  });
}
async function tick() {
  const now = Math.floor(Date.now() / 1000);
  for (const o of S.orders.values()) {
    const m = MARKETS[o.market], age = now - o.time;
    if (age > 31) { send('o' + o.id, 'cancel', [o.id]); continue; }
    if (!o.isClose && !isOpen(m.hours)) { send('o' + o.id, 'reject', [o.id]); continue; }
    const q = price(o.market, 3000), ts = q && Math.floor(q.at / 1000); if (q && ts > o.time) send('o' + o.id, 'fill', [o.id, p8(q.p), ts]);
  }
  for (const p of S.positions.values()) {
    if (p.closeOrder && now - p.openedAt < 60) continue; const q = price(p.market, 3000); if (!q) continue;
    const w = worth(p, q.p, Date.now(), await termsOf(p.termsId)), ts = Math.floor(q.at / 1000); if (ts < p.openedAt) continue;
    if (w.state === 'liq') send('p' + p.id, 'liquidate', [p.id, p8(q.p), ts]); else if (w.state === 'cap') send('p' + p.id, 'closeAtCap', [p.id, p8(q.p), ts]);
  }
}
export async function startKeeper() {
  if (!cfg.keeperKey || !cfg.house) return; signer = new ethers.Wallet(cfg.keeperKey); status.address = signer.address;
  try { const want = await house().keeper(); if (want !== signer.address) return console.log(`[keeper] KEEPER_KEY is ${signer.address}, the contract expects ${want}: not started`); } catch (e) { console.log('[keeper] waiting for the chain:', e.shortMessage || e.message); return setTimeout(startKeeper, 5000); }
  status.on = true; let on = false; const run = async () => { if (on || !S.ready) return; on = true; try { await tick(); } catch (e) { console.log('[keeper]', e.message); } on = false; };
  setInterval(run, 200); onChain((k) => k === 'order' && run()); console.log('[keeper] filling as', signer.address);
}
