// Local development: an anvil chain, a stand-in USDC, the real contract, the keeper and the site, on live Hyperliquid prices.
import { ethers } from 'ethers';
import { deployAll, startAnvil } from '../scripts/lib.mjs';
import { ERC20_ABI, HOUSE_ABI } from '../client/abi.js';
const PORT = process.env.PORT || '8410', anvil = await startAnvil(+PORT + 1); process.on('exit', anvil.stop); for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => process.exit());
const provider = new ethers.JsonRpcProvider(anvil.url, 31337, { staticNetwork: true, cacheTimeout: -1, pollingInterval: 100 });
const hd = (i) => ethers.HDNodeWallet.fromPhrase('test test test test test test test test test test test junk', undefined, `m/44'/60'/0'/0/${i}`); // anvil's public test accounts
const [dep, alice, bob] = [0, 1, 4].map((i) => new ethers.NonceManager(hd(i).connect(provider)));
const d = await deployAll(dep, { usdc: null, keeper: hd(2).address, treasury: hd(3).address, log: (m) => console.log('[dev]', m) });
const usdc = new ethers.Contract(d.usdc, [...ERC20_ABI, 'function mint(address,uint256)'], dep), U = 1_000_000n;
for (const [i, a] of [[1, 25_000n], [4, 400_000n]]) await (await usdc.mint(hd(i).address, a * U)).wait();
await (await usdc.connect(bob).approve(d.house, ethers.MaxUint256)).wait(); await (await new ethers.Contract(d.house, HOUSE_ABI, bob).deposit(250_000n * U)).wait();
await provider.send('evm_setIntervalMining', [1]);
Object.assign(process.env, { PORT, CHAIN_ID: '31337', RPC_URL: anvil.url, HOUSE_ADDR: d.house, USDC_ADDR: d.usdc, START_BLOCK: String(d.block), KEEPER_KEY: hd(2).privateKey, DEV_KEY: hd(1).privateKey, POLL_MS: '300' });
await import('../server/index.js');
