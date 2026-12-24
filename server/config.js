import { readFileSync, existsSync } from 'node:fs';
const read = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url), 'utf8'));
export const env = process.env, num = (k, d) => (env[k] === undefined || env[k] === '' ? d : Number(env[k]));
export const own = read('../project.json');
export const CHAIN_ID = num('CHAIN_ID', 57073);
const file = `../deployments/${CHAIN_ID}.json`, dep = existsSync(new URL(file, import.meta.url)) ? read(file) : {};
const INK = CHAIN_ID === 57073;
export const cfg = {
  chainId: CHAIN_ID, network: INK ? 'Ink' : 'Local chain',
  rpcs: (env.RPC_URL || 'https://rpc-gel.inkonchain.com,https://rpc-qnd.inkonchain.com').split(','), browserRpc: env.BROWSER_RPC || (env.RPC_URL || 'https://rpc-gel.inkonchain.com').split(',')[0],
  explorer: INK ? 'https://explorer.inkonchain.com' : '', usdc: env.USDC_ADDR || dep.usdc || '0x2D270e6886d130D724215A266106e6832161EAEd',
  house: env.HOUSE_ADDR || dep.house || '', block: num('START_BLOCK', dep.block || 0), keeperKey: env.KEEPER_KEY || '', devKey: INK ? '' : env.DEV_KEY || '',
};
