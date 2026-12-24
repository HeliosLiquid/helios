// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

interface IERC20 {
    function balanceOf(address) external view returns (uint256);
    function transfer(address, uint256) external returns (bool);
    function transferFrom(address, address, uint256) external returns (bool);
}

/// @title House
/// @notice 500x to 1,000x perpetuals against a pool that anyone can fund.
///  - The largest payout of a position is set aside when it opens. A position the pool cannot cover does not open.
///  - Nobody can take USDC out of this contract except traders (payouts), depositors (their shares), referrers and the
///    treasury (its stated cut of fees). There is no upgrade path and no rescue function.
///  - Prices come from the keeper. It can only fill a request with a price seen after that request, inside the trader's
///    slippage, and no further from the last price than the clamp allows. That is trust in the keeper, stated plainly.
///  USDC amounts have 6 decimals, prices 8.
contract House {
    // ---------------------------------------------------------------- types
    struct Terms {
        uint32 feePpm; // of size, at open
        uint32 spreadPpm; // each side of the price
        uint32 borrowPpmHour; // of size, per started hour after the first
        uint16 entryTaxBps; // of collateral
        uint16 winTaxBps; // of profit
        uint16 maintenanceBps; // of margin: below it the position is liquidated
        uint16 rebateBps; // of a loss, back to the trader (half to a referrer, if there is one)
        uint16 treasuryFeeBps; // the treasury's part of the opening fee; the rest is the pool's
        uint16 capX; // most a position can pay, in multiples of its collateral
    }

    struct Market {
        bool listed;
        bool paused;
        uint32 minLev;
        uint32 maxLev;
        uint64 lastAt;
        uint128 lastPrice;
    }

    struct Order {
        address trader;
        bool isClose;
        bool isLong;
        uint16 market;
        uint32 lev;
        uint64 at;
        uint32 termsId;
        uint128 collateral;
        uint128 bound; // worst price accepted
        uint256 positionId;
    }

    struct Position {
        address trader;
        bool isLong;
        uint16 market;
        uint32 lev;
        uint64 openedAt;
        uint32 termsId;
        uint128 collateral;
        uint128 margin;
        uint128 size;
        uint128 entry;
        uint256 closeOrder;
    }

    // ---------------------------------------------------------------- constants
    uint256 public constant FILL_WINDOW = 30; // seconds a request can be filled for; after that anyone can cancel it
    uint256 public constant MIN_HOLD = 15; // seconds before a close can be requested
    uint256 public constant MAX_PRICE_AGE = 15;
    uint256 public constant STALE = 1 days; // with no price for this long, a trader can settle at the last one
    uint256 public constant COOLDOWN = 1 days; // notice a depositor gives before taking money out
    uint256 public constant EXIT_WINDOW = 2 days; // and how long that notice then stays good
    uint256 public constant SIDE_CAP_BPS = 5000; // one side of one market can tie up at most half the pool
    uint256 private constant VIRTUAL = 1e3; // virtual shares: makes the first deposit unmanipulable

    IERC20 public immutable usdc;

    // ---------------------------------------------------------------- state
    address public owner;
    address public pendingOwner;
    address public keeper;
    address public treasury;
    bool public paused;
    uint128 public minCollateral = 5e6;
    uint128 public maxCollateral = 1000e6;

    Terms[] private _terms;
    Market[] private _markets;
    mapping(uint256 => Order) public orders;
    mapping(uint256 => Position) public positions;
    uint256 public nextOrder = 1;
    uint256 public nextPosition = 1;
    mapping(uint256 => mapping(bool => uint256)) public sideReserved;

    uint256 public pool; // USDC that belongs to depositors
    uint256 public reserved; // part of it set aside for open positions
    uint256 public held; // collateral of waiting requests and margin of open positions
    uint256 public owedTotal;
    uint256 public treasuryFees;
    mapping(address => uint256) public owed;

    uint256 public totalShares;
    mapping(address => uint256) public shares;
    struct Exit { uint256 shares; uint256 readyAt; }
    mapping(address => Exit) public exits;

    struct Agent { address key; uint64 until; }
    mapping(address => Agent) public agents;
    mapping(address => address) public referrerOf;

    // ---------------------------------------------------------------- events
    event MarketAdded(uint256 indexed market, uint32 minLev, uint32 maxLev);
    event MarketSet(uint256 indexed market, bool paused, uint32 minLev, uint32 maxLev);
    event TermsAdded(uint256 indexed termsId, Terms terms);
    event Requested(uint256 indexed id, address indexed trader, uint256 indexed market, bool isClose, bool isLong, uint256 lev, uint256 collateral, uint256 bound, uint256 positionId);
    event Cancelled(uint256 indexed id, address indexed trader, uint256 positionId, uint8 reason);
    event Opened(uint256 indexed id, address indexed trader, uint256 indexed market, uint256 orderId, bool isLong, uint256 lev, uint256 collateral, uint256 margin, uint256 size, uint256 entry, uint256 termsId);
    event Closed(uint256 indexed id, address indexed trader, uint256 indexed market, uint8 kind, uint256 price, uint256 collateral, uint256 payout, uint256 rebate);
    event Deposited(address indexed who, uint256 amount, uint256 shares);
    event ExitRequested(address indexed who, uint256 shares, uint256 readyAt);
    event Withdrawn(address indexed who, uint256 amount, uint256 shares);
    event AgentSet(address indexed trader, address key, uint64 until);
    event ReferrerSet(address indexed trader, address indexed referrer);
    event RoleSet(string role, address who);
    event PausedSet(bool paused);

    // why a request was not filled
    uint8 constant BY_TIME = 0; // nobody filled it in time, or the trader took it back
    uint8 constant BY_SLIPPAGE = 1;
    uint8 constant BY_ROOM = 2; // the pool could not set aside the largest payout
    uint8 constant BY_HALT = 3; // market closed or paused
    uint8 constant BY_END = 4; // the position ended first
    // how a position ended
    uint8 constant CLOSE = 0;
    uint8 constant LIQUIDATED = 1;
    uint8 constant CAPPED = 2;
    uint8 constant STALE_CLOSE = 3;

    modifier onlyOwner() { require(msg.sender == owner, "not owner"); _; }
    modifier onlyKeeper() { require(msg.sender == keeper, "not keeper"); _; }

    uint256 private _lock = 1;
    modifier nonReentrant() { require(_lock == 1, "reentrant"); _lock = 2; _; _lock = 1; }

    constructor(address usdc_, address keeper_, address treasury_, Terms memory t) {
        require(usdc_ != address(0) && keeper_ != address(0) && treasury_ != address(0), "zero");
        usdc = IERC20(usdc_);
        owner = msg.sender;
        keeper = keeper_;
        treasury = treasury_;
        _addTerms(t);
    }

    // ---------------------------------------------------------------- views
    function marketCount() external view returns (uint256) { return _markets.length; }
    function market(uint256 i) external view returns (Market memory) { return _markets[i]; }
    function termsCount() external view returns (uint256) { return _terms.length; }
    function terms(uint256 i) external view returns (Terms memory) { return _terms[i]; }
    function free() public view returns (uint256) { return pool - reserved; }
    /// @notice Everything this contract owes to somebody. Its USDC balance is never below this.
    function obligations() external view returns (uint256) { return pool + held + owedTotal + treasuryFees; }
    function assetsOf(address who) external view returns (uint256) { return _toAssets(shares[who]); }
    function _toAssets(uint256 s) private view returns (uint256) { return (s * (pool + 1)) / (totalShares + VIRTUAL); }

    /// @notice What a position is worth at `price`, before the payout cap: margin, plus or minus the move, less borrow.
    function equity(uint256 id, uint256 price) public view returns (int256) {
        Position storage p = positions[id];
        Terms storage t = _terms[p.termsId];
        uint256 exit = p.isLong ? price - (price * t.spreadPpm) / 1e6 : price + (price * t.spreadPpm) / 1e6;
        int256 move = (int256(uint256(p.size)) * (int256(exit) - int256(uint256(p.entry)))) / int256(uint256(p.entry));
        if (!p.isLong) move = -move;
        uint256 hrs = (block.timestamp - p.openedAt) / 1 hours; // the first hour is free
        return int256(uint256(p.margin)) + move - int256((uint256(p.size) * t.borrowPpmHour * hrs) / 1e6);
    }

    // ---------------------------------------------------------------- trading
    /// @notice Ask for a position. The collateral is taken now and comes back if the request is not filled.
    /// @param trader the account the position belongs to; `msg.sender` must be it, or its one-tap key
    function requestOpen(address trader, uint256 mkt, bool isLong, uint256 lev, uint256 collateral, uint256 bound, address referrer) external nonReentrant returns (uint256 id) {
        _auth(trader);
        Market storage m = _markets[mkt];
        require(!paused && !m.paused, "paused");
        require(lev >= m.minLev && lev <= m.maxLev, "leverage");
        require(collateral >= minCollateral && collateral <= maxCollateral, "collateral");
        require(bound > 0 && bound <= type(uint128).max, "bound");
        if (referrer != address(0) && msg.sender == trader) _refer(trader, referrer);
        _pull(trader, collateral);
        held += collateral;
        id = nextOrder++;
        orders[id] = Order(trader, false, isLong, uint16(mkt), uint32(lev), uint64(block.timestamp), uint32(_terms.length - 1), uint128(collateral), uint128(bound), 0);
        emit Requested(id, trader, mkt, false, isLong, lev, collateral, bound, 0);
    }

    /// @notice Ask to close a position. `bound` is the worst price accepted.
    function requestClose(uint256 positionId, uint256 bound) external nonReentrant returns (uint256 id) {
        Position storage p = positions[positionId];
        require(p.trader != address(0), "no position");
        _auth(p.trader);
        require(p.closeOrder == 0, "already closing");
        require(block.timestamp >= p.openedAt + MIN_HOLD, "min hold");
        require(bound <= type(uint128).max, "bound");
        id = nextOrder++;
        p.closeOrder = id;
        orders[id] = Order(p.trader, true, p.isLong, p.market, p.lev, uint64(block.timestamp), p.termsId, 0, uint128(bound), positionId);
        emit Requested(id, p.trader, p.market, true, p.isLong, p.lev, 0, bound, positionId);
    }

    /// @notice Once the fill window has passed, anyone can send a request's collateral home.
    function cancel(uint256 id) external nonReentrant {
        Order storage o = orders[id];
        require(o.trader != address(0), "no order");
        require(block.timestamp > o.at + FILL_WINDOW, "too early");
        _drop(id, BY_TIME);
    }

    /// @notice The price feed has been silent for a day: settle at the last price this market saw.
    function settleStale(uint256 positionId) external nonReentrant {
        Position storage p = positions[positionId];
        require(p.trader != address(0), "no position");
        _auth(p.trader);
        Market storage m = _markets[p.market];
        require(block.timestamp > m.lastAt + STALE, "feed is live");
        _finish(positionId, m.lastPrice, STALE_CLOSE);
    }

    /// @notice Let a key trade for you until `until`. It can open and close; payouts still go only to you, and it can
    ///  spend no more than the USDC you approved. Any ETH sent along goes to the key, for gas.
    function setAgent(address key, uint64 until) external payable nonReentrant {
        require(key != msg.sender, "same key");
        agents[msg.sender] = Agent(key, until);
        emit AgentSet(msg.sender, key, until);
        if (msg.value > 0) {
            require(key != address(0), "no key");
            (bool ok,) = key.call{value: msg.value}("");
            require(ok, "gas transfer failed");
        }
    }

    function setReferrer(address referrer) external { _refer(msg.sender, referrer); }

    /// @notice Collect referral rewards, or a payout whose transfer failed.
    function claim() external nonReentrant {
        uint256 a = owed[msg.sender];
        require(a > 0, "nothing owed");
        owed[msg.sender] = 0;
        owedTotal -= a;
        _push(msg.sender, a);
    }

    function _auth(address trader) private view {
        if (msg.sender == trader) return;
        Agent storage a = agents[trader];
        require(a.key == msg.sender && block.timestamp < a.until, "not yours");
    }

    function _refer(address trader, address referrer) private {
        if (referrerOf[trader] != address(0) || referrer == trader || referrer == address(0)) return;
        referrerOf[trader] = referrer;
        emit ReferrerSet(trader, referrer);
    }

    // ---------------------------------------------------------------- keeper
    /// @notice Fill a request at a price seen at `ts`, after the request was made.
    function fill(uint256 id, uint256 price, uint256 ts) external onlyKeeper nonReentrant {
        Order memory o = orders[id];
        require(o.trader != address(0), "no order");
        require(ts > o.at, "price before request");
        require(block.timestamp <= o.at + FILL_WINDOW, "too late");
        _see(o.market, price, ts);
        if (o.isClose) {
            if (o.bound != 0 && (o.isLong ? price < o.bound : price > o.bound)) return _drop(id, BY_SLIPPAGE);
            Position storage p = positions[o.positionId];
            uint8 kind = CLOSE;
            if (_isLiquidatable(o.positionId, price)) kind = LIQUIDATED;
            p.closeOrder = 0;
            delete orders[id];
            return _finish(o.positionId, price, kind);
        }
        if (paused || _markets[o.market].paused) return _drop(id, BY_HALT);
        Terms storage t = _terms[o.termsId];
        uint256 entry = o.isLong ? price + (price * t.spreadPpm) / 1e6 : price - (price * t.spreadPpm) / 1e6;
        if (o.isLong ? entry > o.bound : entry < o.bound) return _drop(id, BY_SLIPPAGE);

        uint256 size = uint256(o.collateral) * o.lev;
        uint256 fee = (size * t.feePpm) / 1e6;
        uint256 tax = (uint256(o.collateral) * t.entryTaxBps) / 1e4;
        uint256 margin = o.collateral - fee - tax;
        uint256 toTreasury = tax + (fee * t.treasuryFeeBps) / 1e4;
        uint256 room = uint256(o.collateral) * t.capX - margin;
        uint256 newPool = pool + (o.collateral - margin - toTreasury);
        uint256 side = sideReserved[o.market][o.isLong] + room;
        if (reserved + room > newPool || side > (newPool * SIDE_CAP_BPS) / 1e4) return _drop(id, BY_ROOM);

        pool = newPool;
        treasuryFees += toTreasury;
        held -= o.collateral - margin;
        reserved += room;
        sideReserved[o.market][o.isLong] = side;
        uint256 pid = nextPosition++;
        positions[pid] = Position(o.trader, o.isLong, o.market, o.lev, uint64(block.timestamp), o.termsId, o.collateral, uint128(margin), uint128(size), uint128(entry), 0);
        delete orders[id];
        emit Opened(pid, o.trader, o.market, id, o.isLong, o.lev, o.collateral, margin, size, entry, o.termsId);
    }

    /// @notice Send an open request back without filling it, for example because its market is closed.
    function reject(uint256 id) external onlyKeeper nonReentrant {
        require(orders[id].trader != address(0) && !orders[id].isClose, "no open order");
        _drop(id, BY_HALT);
    }

    function liquidate(uint256 positionId, uint256 price, uint256 ts) external onlyKeeper nonReentrant {
        Position storage p = _live(positionId, ts);
        _see(p.market, price, ts);
        require(_isLiquidatable(positionId, price), "healthy");
        _finish(positionId, price, LIQUIDATED);
    }

    /// @notice A position at its largest payout can grow no further: close it and pay it.
    function closeAtCap(uint256 positionId, uint256 price, uint256 ts) external onlyKeeper nonReentrant {
        Position storage p = _live(positionId, ts);
        _see(p.market, price, ts);
        require(equity(positionId, price) >= int256(uint256(p.collateral) * _terms[p.termsId].capX), "below cap");
        _finish(positionId, price, CAPPED);
    }

    function _live(uint256 id, uint256 ts) private view returns (Position storage p) {
        p = positions[id];
        require(p.trader != address(0), "no position");
        require(ts >= p.openedAt, "price before open");
    }

    function _isLiquidatable(uint256 id, uint256 price) private view returns (bool) {
        Position storage p = positions[id];
        return equity(id, price) <= int256((uint256(p.margin) * _terms[p.termsId].maintenanceBps) / 1e4);
    }

    /// Prices are fresh, only move forward in time, and cannot jump: 5% from the last one plus 1% for each minute since.
    function _see(uint256 mkt, uint256 price, uint256 ts) private {
        Market storage m = _markets[mkt];
        require(price > 0 && price <= type(uint128).max, "price");
        require(ts <= block.timestamp + 2 && ts + MAX_PRICE_AGE >= block.timestamp, "price age");
        require(ts >= m.lastAt, "price order");
        if (m.lastPrice != 0) {
            uint256 last = m.lastPrice;
            uint256 pct = 5 + (ts - m.lastAt) / 60;
            require((price > last ? price - last : last - price) * 100 <= last * pct, "price jump");
        }
        m.lastPrice = uint128(price);
        m.lastAt = uint64(ts);
    }

    // ---------------------------------------------------------------- settlement
    function _finish(uint256 id, uint256 price, uint8 kind) private {
        Position memory p = positions[id];
        Terms memory t = _terms[p.termsId];
        uint256 cap = uint256(p.collateral) * t.capX;
        uint256 gross;
        if (kind != LIQUIDATED) {
            int256 e = equity(id, price);
            if (e > 0) gross = uint256(e) > cap ? cap : uint256(e);
        }
        uint256 tax = gross > p.collateral ? ((gross - p.collateral) * t.winTaxBps) / 1e4 : 0;
        uint256 rebate = gross < p.collateral ? ((p.collateral - gross) * t.rebateBps) / 1e4 : 0;

        uint256 room = cap - p.margin;
        reserved -= room;
        sideReserved[p.market][p.isLong] -= room;
        held -= p.margin;
        pool = pool + p.margin - gross - rebate; // never below what is still reserved: gross + rebate <= margin + room
        treasuryFees += tax;
        delete positions[id];
        if (p.closeOrder != 0) {
            delete orders[p.closeOrder];
            emit Cancelled(p.closeOrder, p.trader, id, BY_END);
        }

        uint256 toRef;
        address ref = referrerOf[p.trader];
        if (rebate > 0 && ref != address(0)) {
            toRef = rebate / 2;
            owed[ref] += toRef;
            owedTotal += toRef;
        }
        emit Closed(id, p.trader, p.market, kind, price, p.collateral, gross - tax, rebate - toRef);
        _pay(p.trader, gross - tax + rebate - toRef);
    }

    function _drop(uint256 id, uint8 reason) private {
        Order memory o = orders[id];
        delete orders[id];
        if (o.isClose) positions[o.positionId].closeOrder = 0;
        held -= o.collateral;
        emit Cancelled(id, o.trader, o.positionId, reason);
        _pay(o.trader, o.collateral);
    }

    // ---------------------------------------------------------------- the pool
    function deposit(uint256 amount) external nonReentrant returns (uint256 s) {
        s = (amount * (totalShares + VIRTUAL)) / (pool + 1);
        require(s > 0, "too small");
        _pull(msg.sender, amount);
        pool += amount;
        totalShares += s;
        shares[msg.sender] += s;
        emit Deposited(msg.sender, amount, s);
    }

    /// @notice Give notice. The shares keep earning and losing until they are withdrawn.
    function requestExit(uint256 s) external {
        require(s > 0 && s <= shares[msg.sender], "shares");
        exits[msg.sender] = Exit(s, block.timestamp + COOLDOWN);
        emit ExitRequested(msg.sender, s, block.timestamp + COOLDOWN);
    }

    /// @notice Take out up to the noticed shares, at today's value, from money not set aside for open positions.
    function withdraw(uint256 s) external nonReentrant returns (uint256 amount) {
        Exit storage e = exits[msg.sender];
        require(s > 0 && s <= e.shares, "shares");
        require(block.timestamp >= e.readyAt, "cooldown");
        require(block.timestamp <= e.readyAt + EXIT_WINDOW, "notice expired");
        amount = _toAssets(s);
        require(amount <= free(), "set aside for open positions");
        e.shares -= s;
        shares[msg.sender] -= s;
        totalShares -= s;
        pool -= amount;
        emit Withdrawn(msg.sender, amount, s);
        _push(msg.sender, amount);
    }

    // ---------------------------------------------------------------- owner
    // The owner lists markets, sets terms inside the limits below for positions not yet requested, pauses new positions
    // and names the keeper and the treasury. It cannot touch the pool, collateral, open positions or closing.
    function addMarket(uint32 minLev, uint32 maxLev) external onlyOwner returns (uint256 id) {
        require(minLev > 0 && minLev <= maxLev && maxLev <= 1000, "leverage");
        require(_markets.length < type(uint16).max, "full");
        id = _markets.length;
        _markets.push(Market(true, false, minLev, maxLev, 0, 0));
        emit MarketAdded(id, minLev, maxLev);
    }

    function setMarket(uint256 id, bool paused_, uint32 minLev, uint32 maxLev) external onlyOwner {
        require(minLev > 0 && minLev <= maxLev && maxLev <= 1000, "leverage");
        Market storage m = _markets[id];
        (m.paused, m.minLev, m.maxLev) = (paused_, minLev, maxLev);
        emit MarketSet(id, paused_, minLev, maxLev);
    }

    function addTerms(Terms calldata t) external onlyOwner { _addTerms(t); }

    function _addTerms(Terms memory t) private {
        require(t.feePpm <= 200 && t.spreadPpm <= 200 && t.borrowPpmHour <= 200, "fees");
        require(t.entryTaxBps <= 100 && t.winTaxBps <= 500 && t.maintenanceBps <= 2000, "taxes");
        require(t.rebateBps <= 2000 && t.treasuryFeeBps <= 5000 && t.capX >= 2 && t.capX <= 100, "limits");
        _terms.push(t);
        emit TermsAdded(_terms.length - 1, t);
    }

    function setCollateral(uint128 min, uint128 max) external onlyOwner {
        require(min >= 1e6 && min <= max && max <= 100_000e6, "collateral");
        (minCollateral, maxCollateral) = (min, max);
    }

    function setPaused(bool p) external onlyOwner { paused = p; emit PausedSet(p); }
    function setKeeper(address k) external onlyOwner { require(k != address(0), "zero"); keeper = k; emit RoleSet("keeper", k); }
    function setTreasury(address t) external onlyOwner { require(t != address(0), "zero"); treasury = t; emit RoleSet("treasury", t); }
    function transferOwnership(address o) external onlyOwner { pendingOwner = o; }
    function acceptOwnership() external {
        require(msg.sender == pendingOwner, "not pending");
        (owner, pendingOwner) = (msg.sender, address(0));
        emit RoleSet("owner", msg.sender);
    }

    function sweepFees() external nonReentrant {
        uint256 a = treasuryFees;
        treasuryFees = 0;
        _push(treasury, a);
    }

    // ---------------------------------------------------------------- USDC
    function _pull(address from, uint256 a) private {
        (bool ok, bytes memory r) = address(usdc).call(abi.encodeCall(IERC20.transferFrom, (from, address(this), a)));
        require(ok && (r.length == 0 || abi.decode(r, (bool))), "transfer failed");
    }

    function _try(address to, uint256 a) private returns (bool) {
        (bool ok, bytes memory r) = address(usdc).call(abi.encodeCall(IERC20.transfer, (to, a)));
        return ok && (r.length == 0 || abi.decode(r, (bool)));
    }

    function _push(address to, uint256 a) private { require(_try(to, a), "transfer failed"); }

    /// A payout that cannot be delivered (USDC can block an address) must not stop the settlement: it waits in `owed`.
    function _pay(address to, uint256 a) private {
        if (a > 0 && !_try(to, a)) { owed[to] += a; owedTotal += a; }
    }
}
