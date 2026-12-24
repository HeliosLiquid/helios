// The wallet, and the one-tap key: a key kept in this browser that may open and close for you, and cannot receive your money.
import { HOUSE_ABI, ERC20_ABI } from '/abi.js';
import { $, $$, esc, config, dialog, toast, store, short, usd, typed, api, NAME } from '/ui.js';
const E = window.ethers, found = new Map(), subs = [];
addEventListener('eip6963:announceProvider', (e) => { const d = e.detail; if (d?.info?.rdns && d.provider) found.set(d.info.rdns, d); }); dispatchEvent(new Event('eip6963:requestProvider'));
export const W = { a: '', signer: null, cfg: null, acct: null, on: (f) => subs.push(f) }; const tell = () => subs.forEach((f) => f());
const units = (v) => E.parseUnits((+v).toFixed(6), 6); export const p8 = (v) => E.parseUnits((+v).toFixed(8), 8);
let reader; const rpc = () => (reader ||= new E.JsonRpcProvider(W.cfg.rpc, W.cfg.chainId, { staticNetwork: true, batchMaxCount: 1, cacheTimeout: -1, pollingInterval: 500 }));
const SAY = { 'min hold': 'A position can be closed 15 seconds after it opened.', 'already closing': 'This position is already closing.', paused: 'New positions are paused on this market. Closing still works.', leverage: 'This market does not take that leverage.', collateral: 'Collateral has to be between 5 and 1,000 USDC.', 'transfer failed': 'The USDC did not move. Check your balance and approval.', 'not yours': 'One-tap trading has ended. Turn it on again.', 'no position': 'That position has already ended.', 'no order': 'That request has already been handled.', cooldown: 'The 24 hour notice has not passed yet.', 'notice expired': 'That notice has expired. Give notice again.', 'set aside for open positions': 'That money is backing open positions right now. Try less, or try again shortly.', 'too early': 'The fill window has not passed yet.' };
export const why = (e) => { const r = e?.reason || e?.revert?.args?.[0]; if (SAY[r]) return SAY[r]; if (e?.code === 'ACTION_REJECTED' || e?.code === 4001) return 'You turned it down in your wallet.'; if (e?.code === 'INSUFFICIENT_FUNDS' || /insufficient funds/i.test(e?.message)) return 'Not enough ETH on Ink for gas.'; return e?.shortMessage || e?.message || 'Something went wrong.'; };

export async function connect(how, quiet) {
  const cfg = (W.cfg = await config()); if (!cfg.house) { if (!quiet) toast('Live trading opens when the contract is on Ink. Practice works now.', true); return; }
  if (!how) { const list = [...found.values()].map((d) => ({ how: d.info.rdns, name: d.info.name, icon: /^data:image\//.test(d.info.icon) ? d.info.icon : '' })); if (!list.length && window.ethereum) list.push({ how: 'injected', name: 'Browser wallet' }); if (cfg.devKey) list.push({ how: 'dev', name: 'Local test wallet' });
    how = await new Promise((r) => { const d = dialog(`<h2>Connect a wallet</h2>${list.map((w, i) => `<button class="wl" data-i="${i}">${w.icon ? `<img src="${esc(w.icon)}" alt="">` : ''}${esc(w.name)}</button>`).join('') || `<p class="mut">No wallet was found in this browser.</p><a class="wl" href="https://metamask.app.link/dapp/${location.host}">Open in MetaMask</a>`}<button class="btn g" data-x>Close</button>`); let v; $$('[data-i]', d).forEach((b) => (b.onclick = () => { v = list[b.dataset.i].how; d.close(); })); d.addEventListener('close', () => r(v)); }); if (!how) return; }
  try {
    if (how === 'dev') W.signer = new E.NonceManager(new E.Wallet(cfg.devKey, rpc()));
    else { const p = found.get(how)?.provider || (how === 'injected' ? window.ethereum : null); if (!p) return; const acc = await p.request({ method: quiet ? 'eth_accounts' : 'eth_requestAccounts' }); if (!acc.length) return;
      const right = async () => BigInt(await p.request({ method: 'eth_chainId' })) === BigInt(cfg.chainId);
      if (!(await right())) { if (quiet) return; try { await p.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: cfg.chainHex }] }); } catch (e) { if (e.code === 4001) throw e; await p.request({ method: 'wallet_addEthereumChain', params: [{ chainId: cfg.chainHex, chainName: cfg.network, nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: [cfg.rpc], blockExplorerUrls: cfg.explorer ? [cfg.explorer] : undefined }] }); } if (!(await right())) throw new Error(`Switch your wallet to ${cfg.network} and connect again.`); }
      W.signer = await new E.BrowserProvider(p).getSigner(); p.on?.('accountsChanged', () => location.reload()); p.on?.('chainChanged', () => location.reload()); }
    W.a = await W.signer.getAddress(); store.set('wallet', how); await refresh(); tell();
  } catch (e) { if (!quiet) toast(why(e), true); }
}
export const restore = () => { const h = store.get('wallet'); if (h) setTimeout(() => connect(h, true), h === 'dev' ? 0 : 250); };
export const disconnect = () => { store.set('wallet', null); W.a = ''; W.signer = W.acct = null; tell(); };
export async function refresh() { if (!W.a) return; const a = W.a, r = await api('account?a=' + a).catch(() => null); if (r && a === W.a) { W.acct = r; tell(); } }
const H = (s = W.signer) => new E.Contract(W.cfg.house, HOUSE_ABI, s), T = () => new E.Contract(W.cfg.usdc, ERC20_ABI, W.signer);
/** Run a transaction with a progress note. Resolves to the receipt, or null. */
export async function tx(label, f, silent) { const t = toast(label + (silent ? '…' : ': confirm in your wallet'), false, true); try { const x = await f(); t.textContent = label + ': on its way'; const r = await x.wait(); t.remove(); refresh(); return r; } catch (e) { t.remove(); W.signer?.reset?.(); toast(`${label} failed. ${why(e)}`, true); return null; } }
async function approve(v) { const have = await T().allowance(W.a, W.cfg.house); return have >= v || !!(await tx(`Approve ${usd(Number(v) / 1e6)} USDC`, () => T().approve(W.cfg.house, v))); }

const slot = () => `key:${W.cfg.chainId}:${W.cfg.house}:${W.a}`;
/** The one-tap key, when the chain agrees that it is ours and still valid. */
export function tap() { const k = W.a && store.get(slot()), g = W.acct?.agent; if (!k || !g || g.until * 1000 < Date.now() + 30000) return null; const w = new E.Wallet(k, rpc()); return w.address === g.key ? w : null; }
/** The one-tap key if it can still pay for a transaction; otherwise the wallet signs, so nobody is stuck without gas. */
async function ready() { const k = tap(); if (!k) return null; try { const [b, f] = await Promise.all([rpc().getBalance(k.address), rpc().getFeeData()]); if (b >= 450_000n * (f.maxFeePerGas || f.gasPrice)) return k; toast('The one-tap key is out of gas, so your wallet will ask. Renew one-tap to refill it.', true); } catch {} return null; }
export async function open({ m, isLong, lev, col, bound }) {
  const v = units(col), k = await ready(), ref = store.get('ref', ''), args = [W.a, m, isLong, lev, v, p8(bound), E.isAddress(ref) && ref.toLowerCase() !== W.a.toLowerCase() ? ref : E.ZeroAddress];
  if (BigInt(W.acct.usdc) < v) return toast('Not enough USDC on Ink in this wallet.', true), null;
  if (k && BigInt(W.acct.allowance) >= v) return tx('Request', () => H(k).requestOpen(...args), true);
  if (!(await approve(v))) return null; return tx('Request', () => H().requestOpen(...args));
}
export const close = async (id, bound) => { const k = await ready(); return tx('Close', () => H(k || W.signer).requestClose(id, p8(bound)), !!k); };
export const cancel = (id) => tx('Cancel', () => H().cancel(id)), claim = () => tx('Claim', () => H().claim()), settle = (id) => tx('Settle', () => H().settleStale(id));
export const deposit = async (v) => (await approve(units(v))) && tx('Deposit', () => H().deposit(units(v))), notice = (s) => tx('Notice', () => H().requestExit(s)), withdraw = (s) => tx('Withdraw', () => H().withdraw(s));
export function tapDialog() {
  const on = tap(), left = W.acct ? Number(W.acct.allowance) / 1e6 : 0;
  const d = dialog(`<h2>One-tap trading</h2><p class="mut">A key made in this browser places your trades, so your wallet does not ask each time. It can open and close positions and spend up to the limit you approve. Payouts always go to your wallet, never to the key.</p>${on ? `<p>On until ${new Date(W.acct.agent.until * 1000).toLocaleString()}. ${usd(left)} of the limit is left.</p>` : ''}<div class="fld"><div class="lab"><span>Spending limit</span></div><label class="amt"><input id="lim" inputmode="decimal" value="500" aria-label="Spending limit in USDC"><span class="mut">USDC</span></label></div><p class="note">Lasts 7 days and sends the key 0.0003 ETH for gas. Two transactions.</p><br><div class="acts"><button class="btn" id="tapon">${on ? 'Renew' : 'Turn on'}</button>${on ? '<button class="btn g" id="tapoff">Turn off</button>' : ''}<button class="btn g" data-x>Close</button></div>`);
  $('#tapon', d).onclick = async () => { const v = typed($('#lim', d).value); if (!(v >= 5)) return toast('Enter a limit of at least 5 USDC.', true); d.close(); const k = store.get(slot()) || E.Wallet.createRandom().privateKey; store.set(slot(), k);
    if (!(await tx('Approve the limit', () => T().approve(W.cfg.house, units(v))))) return; const ref = store.get('ref', ''); if (E.isAddress(ref) && !W.acct.referrer && ref.toLowerCase() !== W.a.toLowerCase() && !(await tx('Record your referrer', () => H().setReferrer(ref)))) return;
    if (await tx('Turn on one-tap', () => H().setAgent(new E.Wallet(k).address, Math.floor(Date.now() / 1000) + 7 * 86400, { value: E.parseEther('0.0003') }))) toast('One-tap trading is on for 7 days.'); };
  const off = $('#tapoff', d); if (off) off.onclick = async () => { d.close(); if (await tx('Turn off one-tap', () => H().setAgent(E.ZeroAddress, 0))) { store.set(slot(), null); tx('Remove the approval', () => T().approve(W.cfg.house, 0)); } };
}
export function walletDialog() { const a = W.acct, u = (v) => usd(Number(v) / 1e6); const d = dialog(`<h2 class="n">${short(W.a)}</h2><div class="kv"><div><span>USDC on Ink</span><b class="n">${u(a.usdc)}</b></div><div><span>ETH for gas</span><b class="n">${(+E.formatEther(a.eth)).toFixed(5)}</b></div><div><span>To claim</span><b class="n">${u(a.owed)}</b></div><div><span>Your referral link</span><button class="btn s g" id="rl">Copy</button></div></div><p class="note">Half of the 5% loss rebate of anyone who arrives by your link is yours, in USDC, for good.</p><br><div class="acts">${a.owed !== '0' ? '<button class="btn" id="cl">Claim</button>' : ''}<button class="btn g" id="tp">One-tap trading</button><button class="btn g" id="dc">Disconnect</button><button class="btn g" data-x>Close</button></div>`);
  $('#rl', d).onclick = () => navigator.clipboard.writeText(`${location.origin}/?ref=${W.a}`).then(() => toast('Link copied'), () => toast('The browser did not allow copying.', true)); $('#dc', d).onclick = () => { d.close(); disconnect(); }; $('#tp', d).onclick = () => { d.close(); tapDialog(); }; if ($('#cl', d)) $('#cl', d).onclick = () => { d.close(); claim(); }; }
export const signText = (t) => W.signer.signMessage(t);
export function walletButton() { const b = $('#wallet'); b.textContent = W.a ? short(W.a) : 'Connect'; b.onclick = () => (W.a && W.acct ? walletDialog() : connect()); }
