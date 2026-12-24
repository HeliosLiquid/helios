// Prices from Hyperliquid's public API: the middle of the best bid and ask, pushed over a websocket, with a REST poll behind it.
import { MARKETS } from '../client/markets.js';
const WS = 'wss://api.hyperliquid.xyz/ws', INFO = 'https://api.hyperliquid.xyz/info';
export const info = async (body) => { const r = await fetch(INFO, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(8000) }); if (!r.ok) throw new Error('Hyperliquid answered ' + r.status); return r.json(); };
export const px = MARKETS.map(() => null); // { p, at } : price and when we last knew it to be current
export const day = MARKETS.map(() => ({ prev: null, vol: null }));
export const secs = MARKETS.map(() => []); // one-second bars, half an hour of them: [t, o, h, l, c]
const by = new Map(MARKETS.map((m) => [m.coin, m.id])), subs = new Set(); let heard = 0;
export const onPrice = (f) => subs.add(f);
function put(id, p, moved = true) {
  if (!(p > 0)) return; const now = Date.now(); px[id] = { p, at: now }; const s = Math.floor(now / 1000), b = secs[id], l = b.at(-1);
  if (l && l[0] === s) { l[2] = Math.max(l[2], p); l[3] = Math.min(l[3], p); l[4] = p; } else { b.push([s, l ? l[4] : p, Math.max(p, l ? l[4] : p), Math.min(p, l ? l[4] : p), p]); if (b.length > 1800) b.shift(); }
  if (moved) for (const f of subs) f(id, p);
}
let ws, wait = 1000;
function open() {
  ws = new WebSocket(WS); const mine = ws; let ping;
  ws.onopen = () => { wait = 1000; heard = Date.now(); for (const m of MARKETS) ws.send(JSON.stringify({ method: 'subscribe', subscription: { type: 'bbo', coin: m.coin } })); ping = setInterval(() => mine.readyState === 1 && mine.send('{"method":"ping"}'), 2000); };
  ws.onmessage = (e) => { heard = Date.now(); let d; try { d = JSON.parse(e.data); } catch { return; } if (d.channel !== 'bbo') return; const id = by.get(d.data.coin), [b, a] = d.data.bbo; if (id !== undefined && b && a) put(id, (+b.px + +a.px) / 2); };
  const again = () => { if (ws !== mine) return; clearInterval(ping); ws = null; setTimeout(open, (wait = Math.min(wait * 2, 15000))); };
  ws.onclose = again; ws.onerror = () => { try { mine.close(); } catch {} again(); };
}
/** A quote that has not changed is still current while the socket answers, so its age is the socket's. Null when we do not know. */
export function live(id, max = 5000) { const q = px[id]; if (!q) return null; const at = Math.max(q.at, ws?.readyState === 1 ? heard : 0); return Date.now() - at <= max ? { p: q.p, at } : null; }
async function poll() {
  try {
    await Promise.all(['', 'xyz'].map(async (dex) => { const [meta, ctx] = await info({ type: 'metaAndAssetCtxs', ...(dex ? { dex } : {}) });
      meta.universe.forEach((u, i) => { const id = by.get(u.name); if (id === undefined) return; day[id] = { prev: +ctx[i].prevDayPx, vol: +ctx[i].dayNtlVlm }; if (!live(id)) put(id, +(ctx[i].midPx || ctx[i].markPx)); }); }));
  } catch (e) { console.log('[feed]', e.message); }
}
export function startFeed() { if (process.env.FEED === 'off') return; open(); poll(); setInterval(poll, 15000); setInterval(() => { if (ws?.readyState === 1 && Date.now() - heard > 10000) ws.close(); }, 3000); }
const cache = new Map(), MS = { '1m': 6e4, '5m': 3e5, '15m': 9e5, '1h': 36e5, '4h': 144e5, '1d': 864e5 };
export async function candles(id, iv) {
  if (iv in { '1s': 1, '5s': 1, '15s': 1 }) { const n = parseInt(iv), out = []; for (const [t, o, h, l, c] of secs[id]) { const k = t - (t % n), x = out.at(-1); if (x && x[0] === k) { x[2] = Math.max(x[2], h); x[3] = Math.min(x[3], l); x[4] = c; } else out.push([k, o, h, l, c]); } return out; }
  const ms = MS[iv]; if (!ms) throw new Error('unknown interval'); const k = id + iv, c = cache.get(k); if (c && Date.now() - c.at < 4000) return c.v;
  const v = info({ type: 'candleSnapshot', req: { coin: MARKETS[id].coin, interval: iv, startTime: Date.now() - ms * 400, endTime: Date.now() } }).then((r) => r.map((x) => [x.t / 1000, +x.o, +x.h, +x.l, +x.c]));
  cache.set(k, { at: Date.now(), v }); v.catch(() => cache.delete(k)); return v;
}
