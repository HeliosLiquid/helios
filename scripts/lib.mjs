import { readFileSync, existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { ethers } from 'ethers';
import { TERMS } from '../client/terms.js';
import { MARKETS } from '../client/markets.js';
export const USDC = '0x2D270e6886d130D724215A266106e6832161EAEd', RPC = 'https://rpc-gel.inkonchain.com';
export const artifact = (n) => { const p = new URL(`../contracts/out/${n}.sol/${n}.json`, import.meta.url); if (!existsSync(p)) throw new Error('contracts are not built: run "npm run build" first'); return JSON.parse(readFileSync(p, 'utf8')); };
export const factory = (n, s) => { const a = artifact(n); return new ethers.ContractFactory(a.abi, a.bytecode.object, s); };
export async function deployAll(signer, { usdc, keeper, treasury, log = () => {} }) {
  if (!usdc) { const m = await factory('MockUSDC', signer).deploy(); await m.waitForDeployment(); usdc = await m.getAddress(); }
  const h = await factory('House', signer).deploy(usdc, keeper, treasury, TERMS), rc = await h.deploymentTransaction().wait(), house = await h.getAddress(); log(`House at ${house}`);
  for (const m of MARKETS) await (await h.addMarket(m.minLev, m.maxLev)).wait(); log(`${MARKETS.length} markets listed`);
  return { usdc, house, keeper, treasury, block: rc.blockNumber };
}
export async function startAnvil(port, chainId = 31337, fork = '') {
  const local = path.join(os.homedir(), '.foundry', 'bin', process.platform === 'win32' ? 'anvil.exe' : 'anvil');
  const proc = spawn(existsSync(local) ? local : 'anvil', ['--port', String(port), '--chain-id', String(chainId), '--silent', ...(fork ? ['--fork-url', fork] : [])], { stdio: 'ignore' });
  let gone = false; proc.on('error', () => { gone = true; }); proc.on('exit', () => { gone = true; }); const url = `http://127.0.0.1:${port}`, stop = () => { try { proc.kill(); } catch {} };
  for (let i = 0; i < 200 && !gone; i++) { try { const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}' }); if (Number((await r.json()).result) === chainId) return { proc, url, stop }; } catch {} await new Promise((r) => setTimeout(r, 150)); }
  stop(); throw new Error(`anvil did not start on port ${port}`);
}
