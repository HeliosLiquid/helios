import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ethers } from 'ethers';
import { cfg, own, num } from './config.js';
import { allow, clientIp, RATE } from './net.js';
import { startFeed, px, day, live as price, candles, onPrice } from './feed.js';
import { S, live, startChain, onChain, ranks, house, provider } from './chain.js';
import { startKeeper, status as keeper } from './keeper.js';
import { MARKETS } from '../client/markets.js';
import { ERC20_ABI } from '../client/abi.js';

const ROOT = fileURLToPath(new URL('../client/', import.meta.url)), PORT = num('PORT', 8410), t0 = Date.now();
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };
const PAGES = { '/': 'index.html', '/pool': 'pool.html', '/docs': 'docs.html' };
const CSP = `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' ${cfg.browserRpc}; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`;
const clean = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const fill = (html) => html.replaceAll('{{NAME}}', clean(own.name)).replaceAll('{{TICKER}}', clean(own.ticker)).replaceAll('{{SITE}}', clean(own.site));

// ---- live stream: prices in one frame every 150 ms, chain events as they are read
const streams = new Set(), dirty = new Set(); const push = (k, d) => { const m = `event: ${k}\ndata: ${JSON.stringify(d)}\n\n`; for (const s of streams) if (s.writableLength < 1e6) s.write(m); };
onPrice((id) => dirty.add(id)); setInterval(() => { if (dirty.size && streams.size) push('px', [...dirty].map((i) => [i, px[i].p])); dirty.clear(); }, 150);
setInterval(() => push('hb', Date.now()), 10000); onChain((k, d) => push('c-' + k, d)); // prefixed: 'open' is an event EventSource raises itself
// ---- chat: kept in memory, signed once per address
const chat = [], who = new Map(), nonces = new Map();
const chatText = (a, n) => `${own.name} chat\n\nSign to post as this address. It is free, sends no transaction and moves no funds.\n\nAddress: ${a}\nNonce: ${n}`;
const body = (req) => new Promise((res, rej) => { let s = ''; req.on('data', (d) => { s += d; if (s.length > 4000) { rej(Object.assign(new Error('too long'), { code: 413 })); req.destroy(); } }); req.on('end', () => { try { res(JSON.parse(s || '{}')); } catch { rej(Object.assign(new Error('bad request'), { code: 400 })); } }); });
const bad = (m, code = 400) => { throw Object.assign(new Error(m), { code }); };
const addr = (a) => { try { return ethers.getAddress(a); } catch { bad('not an address'); } };
const pub = ({ tx, ...x }) => x;

const API = {
  config: () => ({ name: own.name, ticker: own.ticker, token: own.token, x: own.x, repo: own.repo, chainId: cfg.chainId, chainHex: '0x' + cfg.chainId.toString(16), network: cfg.network, rpc: cfg.browserRpc, explorer: cfg.explorer, usdc: cfg.usdc, house: cfg.house, devKey: cfg.devKey || undefined }),
  state: () => ({ live, ready: S.ready, lag: S.head - S.block, keeper: { on: keeper.on, last: keeper.last }, markets: MARKETS.map((m) => ({ id: m.id, px: px[m.id]?.p ?? null, prev: day[m.id].prev, vol: day[m.id].vol, fresh: !!price(m.id) })), pool: S.pool, open: [...S.positions.values()].map(pub), tape: S.tape.slice(-60).map(pub), chat: chat.slice(-60) }),
  candles: async (q) => { const id = +q.get('m'); if (!MARKETS[id]) bad('no such market'); return candles(id, q.get('i') || '1m'); },
  ranks: (q) => ranks(q.get('w'), q.get('by') === 'size' ? 'size' : 'pnl').slice(0, 50),
  account: async (q) => {
    const a = addr(q.get('a')); if (!live) return { orders: [], positions: [], history: [] }; const h = house(), u = new ethers.Contract(cfg.usdc, ERC20_ABI, provider());
    const [bal, allowance, eth, owed, shares, worth, exit, agent, ref] = await Promise.all([u.balanceOf(a), u.allowance(a, cfg.house), provider().getBalance(a), h.owed(a), h.shares(a), h.assetsOf(a), h.exits(a), h.agents(a), h.referrerOf(a)]);
    return { usdc: String(bal), allowance: String(allowance), eth: String(eth), owed: String(owed), shares: String(shares), worth: String(worth), exit: { shares: String(exit.shares), readyAt: Number(exit.readyAt) }, agent: { key: agent.key, until: Number(agent.until) }, referrer: ref === ethers.ZeroAddress ? '' : ref,
      orders: [...S.orders.values()].filter((o) => o.trader === a), positions: [...S.positions.values()].filter((p) => p.trader === a), history: S.closed.filter((c) => c.trader === a).slice(-100).reverse() };
  },
  'chat/nonce': (q) => { const a = addr(q.get('a')), n = ethers.hexlify(ethers.randomBytes(12)); nonces.set(a, n); if (nonces.size > 5000) nonces.delete(nonces.keys().next().value); return { text: chatText(a, n) }; },
};
const POST = {
  'chat/login': (b) => { const a = addr(b.address), n = nonces.get(a); let by = ''; try { by = ethers.verifyMessage(chatText(a, n), b.sig); } catch {} if (!n || by !== a) bad('that signature is not from this address', 401); nonces.delete(a); const t = ethers.hexlify(ethers.randomBytes(24)); who.set(t, a); if (who.size > 5000) who.delete(who.keys().next().value); return { token: t }; },
  chat: (b) => { const a = who.get(b.token); if (!a) bad('sign in to the chat first', 401); const t = String(b.text || '').replace(/[\u0000-\u001f\u200b-\u200f\u202a-\u202e]+/g, ' ').trim().slice(0, 200); if (!t) bad('write something first'); if (/https?:|www\.|\b[\w-]+\.(com|xyz|io|app|net|org|fun|gg|link|me|finance)\b/i.test(t)) bad('links are not allowed in the chat'); if (!allow('say' + a, 6, 30000)) bad('slow down a little', 429); const m = { who: a, text: t, at: Date.now() }; chat.push(m); if (chat.length > 200) chat.shift(); push('chat', m); return { ok: true }; },
};
const files = new Map();
async function file(rel) {
  if (files.has(rel)) return files.get(rel); const full = path.join(ROOT, rel); if (!full.startsWith(ROOT)) return null;
  let b; try { b = await readFile(full); } catch { return null; } const ext = path.extname(full); if (ext === '.html') b = Buffer.from(fill(b.toString())); const f = { b, ext, z: /html|js|css|svg/.test(ext) ? gzipSync(b) : null }; if (cfg.chainId === 57073) files.set(rel, f); return f;
}
const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x'), head = { 'x-content-type-options': 'nosniff', 'referrer-policy': 'strict-origin-when-cross-origin' };
  const json = (code, o) => { res.writeHead(code, { ...head, 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(o)); };
  try {
    if (u.pathname === '/healthz') return json(200, { ok: true, up: Math.round((Date.now() - t0) / 1000) });
    if (u.pathname.startsWith('/api/')) {
      const k = u.pathname.slice(5), ip = clientIp(req); if (!allow(ip, RATE, 60000)) return json(429, { error: 'too many requests, wait a minute' });
      if (k === 'stream') { if (streams.size >= 5000) return json(503, { error: 'busy' }); res.writeHead(200, { ...head, 'content-type': 'text/event-stream', 'cache-control': 'no-store', 'x-accel-buffering': 'no' }); res.write('retry: 2000\n\n'); streams.add(res); req.on('close', () => streams.delete(res)); return; }
      if (req.method === 'POST' && POST[k]) return json(200, await POST[k](await body(req)));
      if (req.method === 'GET' && API[k]) return json(200, await API[k](u.searchParams)); return json(404, { error: 'not found' });
    }
    if (!['GET', 'HEAD'].includes(req.method)) return json(405, { error: 'method not allowed' });
    const f = await file(PAGES[u.pathname] || decodeURIComponent(u.pathname).slice(1)); if (!f) { res.writeHead(302, { location: '/' }); return res.end(); }
    const gz = f.z && /gzip/.test(req.headers['accept-encoding'] || ''); res.writeHead(200, { ...head, 'content-type': TYPES[f.ext] || 'application/octet-stream', 'cache-control': f.ext === '.woff2' || u.pathname.startsWith('/vendor/') ? 'public, max-age=604800' : 'no-cache', ...(f.ext === '.html' ? { 'content-security-policy': CSP } : {}), ...(gz ? { 'content-encoding': 'gzip', vary: 'accept-encoding' } : {}) }); res.end(req.method === 'HEAD' ? undefined : gz ? f.z : f.b);
  } catch (e) { if (!res.headersSent) json(e.code >= 400 && e.code < 600 ? e.code : 502, { error: e.code >= 400 && e.code < 600 ? e.message : 'could not read that just now' }); else res.end(); if (!(e.code >= 400 && e.code < 600)) console.log('[http]', u.pathname, e.shortMessage || e.message); }
});
export const ready = new Promise((r) => server.listen(PORT, () => { console.log(`[site] ${own.name} on http://localhost:${PORT} · ${cfg.network} · ${live ? 'house ' + cfg.house : 'contract not deployed'}`); r(server); }));
startFeed(); startChain(); startKeeper();
