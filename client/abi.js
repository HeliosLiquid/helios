const T = 'tuple(uint32 feePpm,uint32 spreadPpm,uint32 borrowPpmHour,uint16 entryTaxBps,uint16 winTaxBps,uint16 maintenanceBps,uint16 rebateBps,uint16 treasuryFeeBps,uint16 capX)';
export const HOUSE_ABI = [
  'function requestOpen(address trader,uint256 mkt,bool isLong,uint256 lev,uint256 collateral,uint256 bound,address referrer) returns (uint256)',
  'function requestClose(uint256 positionId,uint256 bound) returns (uint256)', 'function cancel(uint256 id)', 'function settleStale(uint256 positionId)',
  'function setAgent(address key,uint64 until) payable', 'function agents(address) view returns (address key,uint64 until)', 'function referrerOf(address) view returns (address)', 'function setReferrer(address)', 'function claim()', 'function owed(address) view returns (uint256)',
  'function fill(uint256 id,uint256 price,uint256 ts)', 'function reject(uint256 id)', 'function liquidate(uint256 positionId,uint256 price,uint256 ts)', 'function closeAtCap(uint256 positionId,uint256 price,uint256 ts)',
  'function deposit(uint256 amount) returns (uint256)', 'function requestExit(uint256 s)', 'function withdraw(uint256 s) returns (uint256)', 'function shares(address) view returns (uint256)', 'function assetsOf(address) view returns (uint256)', 'function exits(address) view returns (uint256 shares,uint256 readyAt)',
  'function pool() view returns (uint256)', 'function reserved() view returns (uint256)', 'function totalShares() view returns (uint256)', 'function obligations() view returns (uint256)', 'function treasuryFees() view returns (uint256)', 'function paused() view returns (bool)', 'function keeper() view returns (address)',
  'function sideReserved(uint256,bool) view returns (uint256)', 'function marketCount() view returns (uint256)', 'function addMarket(uint32 minLev,uint32 maxLev) returns (uint256)', `function terms(uint256) view returns (${T})`, 'function termsCount() view returns (uint256)', 'function transferOwnership(address)',
  'function orders(uint256) view returns (address trader,bool isClose,bool isLong,uint16 market,uint32 lev,uint64 at,uint32 termsId,uint128 collateral,uint128 bound,uint256 positionId)',
  'event Requested(uint256 indexed id,address indexed trader,uint256 indexed market,bool isClose,bool isLong,uint256 lev,uint256 collateral,uint256 bound,uint256 positionId)',
  'event Cancelled(uint256 indexed id,address indexed trader,uint256 positionId,uint8 reason)',
  'event Opened(uint256 indexed id,address indexed trader,uint256 indexed market,uint256 orderId,bool isLong,uint256 lev,uint256 collateral,uint256 margin,uint256 size,uint256 entry,uint256 termsId)',
  'event Closed(uint256 indexed id,address indexed trader,uint256 indexed market,uint8 kind,uint256 price,uint256 collateral,uint256 payout,uint256 rebate)',
  `event TermsAdded(uint256 indexed termsId,${T} terms)`, 'event Deposited(address indexed who,uint256 amount,uint256 shares)', 'event Withdrawn(address indexed who,uint256 amount,uint256 shares)',
];
export const ERC20_ABI = ['function balanceOf(address) view returns (uint256)', 'function allowance(address,address) view returns (uint256)', 'function approve(address,uint256) returns (bool)'];
