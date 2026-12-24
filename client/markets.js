// The markets, in the order they are listed on chain: the index here is the market id in House.sol. Only ever append.
export const MARKETS = [
  ['ETH', 'ETH', 'Ethereum'], ['BTC', 'BTC', 'Bitcoin'], ['SOL', 'SOL', 'Solana'], ['HYPE', 'HYPE', 'Hyperliquid'], ['XRP', 'XRP', 'XRP'], ['BNB', 'BNB', 'BNB'], ['DOGE', 'DOGE', 'Dogecoin'],
  ['NEAR', 'NEAR', 'NEAR'], ['ZEC', 'ZEC', 'Zcash'], ['AAVE', 'AAVE', 'Aave'], ['ENA', 'ENA', 'Ethena'], ['LIT', 'LIT', 'Lighter'],
  ['NVDA', 'xyz:NVDA', 'Nvidia', 'us'], ['AAPL', 'xyz:AAPL', 'Apple', 'us'], ['GOOGL', 'xyz:GOOGL', 'Alphabet', 'us'], ['META', 'xyz:META', 'Meta', 'us'], ['MU', 'xyz:MU', 'Micron', 'us'], ['SNDK', 'xyz:SNDK', 'Sandisk', 'us'], ['SPCX', 'xyz:SPCX', 'SpaceX', 'us'], ['ANT', 'xyz:ANT', 'Anthropic', 'us'],
  ['XYZ100', 'xyz:XYZ100', 'US tech 100', 'cme'], ['SP500', 'xyz:SP500', 'S&P 500', 'cme'],
  ['GOLD', 'xyz:GOLD', 'Gold', 'cme'], ['SILVER', 'xyz:SILVER', 'Silver', 'cme'], ['CL', 'xyz:CL', 'WTI crude', 'cme'], ['BRENT', 'xyz:BRENTOIL', 'Brent crude', 'cme'], ['NATGAS', 'xyz:NATGAS', 'Natural gas', 'cme'],
].map(([sym, coin, name, hours], id) => ({ id, sym, coin, name, hours: hours || null, group: !hours ? 'Crypto' : hours === 'us' ? 'Stocks' : id < 22 ? 'Indices' : 'Commodities', minLev: 500, maxLev: 1000 }));

const NY = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
// NYSE full closures and 13:00 closes, 2026 to 2027. CME trades part of most of these days; new positions wait until the next session.
const OFF = new Set('2026-12-25 2027-01-01 2027-01-18 2027-02-15 2027-03-26 2027-05-31 2027-06-18 2027-07-05 2027-09-06 2027-11-25 2027-12-24'.split(' '));
const HALF = new Set('2026-12-24 2027-11-26'.split(' '));
/** Can a new position open now? Closing never depends on this. */
export function isOpen(hours, at = Date.now()) {
  if (!hours) return true;
  const p = Object.fromEntries(NY.formatToParts(at).map((x) => [x.type, x.value])), day = `${p.year}-${p.month}-${p.day}`, m = +p.hour * 60 + +p.minute, wd = p.weekday;
  if (OFF.has(day)) return false;
  if (hours === 'us') return !['Sat', 'Sun'].includes(wd) && m >= 570 && m < (HALF.has(day) ? 780 : 960);
  if (wd === 'Sat') return false; if (wd === 'Sun') return m >= 1080; // Sunday 18:00
  if (HALF.has(day)) return m < 780;
  return wd === 'Fri' ? m < 1020 : m < 1020 || m >= 1080; // a break from 17:00 to 18:00
}
/** The next time `isOpen` changes, to the minute, looking up to `days` ahead. */
export function nextChange(hours, at = Date.now(), days = 6) {
  if (!hours) return null; const was = isOpen(hours, at); let t = Math.ceil(at / 6e4) * 6e4;
  for (const end = t + days * 864e5; t < end; t += 18e5 - (t % 18e5)) if (isOpen(hours, t) !== was) return t; return null;
}
/** Decimals that show five or six significant digits. */
export const dpOf = (px) => (px >= 10000 ? 1 : px >= 1000 ? 2 : px >= 10 ? 3 : px >= 1 ? 4 : 6);
