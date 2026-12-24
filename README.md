# HELIOS

500x to 1,000x perpetuals on Ink, on 27 markets priced by Hyperliquid, against a pool anyone can fund. The largest payout of a position is set aside before it opens.

- `contracts/src/House.sol`: the only contract. No upgrades, and no function that lets the owner take money out. Not audited by anyone outside the project.
- `server/`: price feed, chain follower, keeper (fills, liquidations, payouts at the cap) and API. `client/`: the site.

```
npm install
npm run build
npm run dev              # local chain, live prices, http://localhost:8410
npm run test:contracts   # then test:unit, test:e2e, test:fork
```

The keeper chooses fill prices inside limits the contract checks: under 15 seconds old, later than the request, inside the trader's slippage, and within 5% of the last price plus 1% for each minute since.

Deploy: `node scripts/deploy.mjs --keys=<file outside this folder>` checks and estimates; `--yes` sends. Then commit `deployments/57073.json` and set `KEEPER_KEY` on the host. Name, links and token address live in `project.json`.
