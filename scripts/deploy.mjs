// Deploys the contract to Ink and lists the markets. Without --yes it only checks and estimates.
//   node scripts/deploy.mjs --keys=C:\path\to\house-keys.txt [--yes]
// The keys file holds DEPLOYER_KEY=, KEEPER_KEY= and TREASURY=0x… ; keep it outside this folder.
import { readFileSync, writeFileSync } from 'node:fs'; import { ethers } from 'ethers';
import { factory, deployAll, USDC, RPC } from './lib.mjs'; import { TERMS } from '../client/terms.js'; import { MARKETS } from '../client/markets.js';
const arg = (k) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3), yes = process.argv.includes('--yes'); if (!arg('keys')) throw new Error('--keys= is missing');
const k = Object.fromEntries(readFileSync(arg('keys'), 'utf8').split(/\r?\n/).filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim()]));
const p = new ethers.JsonRpcProvider(arg('rpc') || RPC, 57073, { staticNetwork: true }), w = new ethers.Wallet(k.DEPLOYER_KEY, p), keeper = new ethers.Wallet(k.KEEPER_KEY).address, treasury = ethers.getAddress(k.TREASURY);
const tx = await factory('House', w).getDeployTransaction(USDC, keeper, treasury, TERMS), gas = (await p.estimateGas({ ...tx, from: w.address })) + 80_000n * BigInt(MARKETS.length), fee = (await p.getFeeData()).maxFeePerGas, bal = await p.getBalance(w.address);
console.log(`deployer ${w.address} holds ${ethers.formatEther(bal)} ETH\nkeeper   ${keeper}\ntreasury ${treasury}\nabout ${gas} gas, ${ethers.formatEther(gas * fee)} ETH at most, plus Ethereum data fees`);
if (!yes) { console.log('nothing was sent; add --yes to deploy'); process.exit(0); }
const d = await deployAll(new ethers.NonceManager(w), { usdc: USDC, keeper, treasury, log: console.log }); writeFileSync(new URL('../deployments/57073.json', import.meta.url), JSON.stringify(d, null, 2) + '\n'); console.log('written to deployments/57073.json: commit it, then set KEEPER_KEY on the host');
