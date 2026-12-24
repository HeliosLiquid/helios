// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {House} from "../src/House.sol";
import {MockUSDC} from "../src/MockUSDC.sol";

interface Vm {
    function warp(uint256) external;
    function prank(address) external;
    function expectRevert(bytes calldata) external;
    function mockCallRevert(address, bytes calldata, bytes calldata) external;
    function clearMockedCalls() external;
    function deal(address, uint256) external;
}

contract HouseTest {
    Vm constant vm = Vm(0x7109709ECfa91a80626fF3989D68f67F5b1DD12D);
    House h;
    MockUSDC u;
    address constant K = address(0xBEEF);
    address constant T = address(0x7EA);
    address constant LP = address(0x11);
    address constant A = address(0xA1);
    address constant B = address(0xB1);
    uint256 now_ = 1_800_000_000;
    uint256 constant PX = 100e8;

    function setUp() public {
        vm.warp(now_);
        u = new MockUSDC();
        h = new House(address(u), K, T, House.Terms(100, 50, 20, 10, 10, 800, 500, 2000, 25));
        h.addMarket(500, 1000);
        h.addMarket(500, 1000);
        for (uint160 i; i < 3; i++) {
            address w = [LP, A, B][i];
            u.mint(w, 1_000_000e6);
            vm.prank(w);
            u.approve(address(h), type(uint256).max);
        }
        vm.prank(LP);
        h.deposit(100_000e6);
    }

    function _go(uint256 s) internal { now_ += s; vm.warp(now_); }
    function ok() internal view { require(u.balanceOf(address(h)) == h.obligations(), "books do not match the balance"); require(h.reserved() <= h.pool(), "under-reserved"); }

    function _open(address w, bool long, uint256 lev, uint256 c, uint256 px) internal returns (uint256 pid) {
        vm.prank(w);
        uint256 id = h.requestOpen(w, 0, long, lev, c, long ? px * 2 : 1, address(0));
        _go(1);
        pid = h.nextPosition();
        vm.prank(K);
        h.fill(id, px, now_);
    }

    function _close(address w, uint256 pid, uint256 px) internal {
        vm.prank(w);
        uint256 id = h.requestClose(pid, 0);
        _go(1);
        vm.prank(K);
        h.fill(id, px, now_);
    }

    function testOpenNumbers() public {
        uint256 pid = _open(A, true, 1000, 100e6, PX);
        (, , , , , , uint128 c, uint128 margin, uint128 size, uint128 entry,) = h.positions(pid);
        require(c == 100e6 && size == 100_000e6, "size");
        require(margin == 100e6 - 10e6 - 0.1e6, "margin"); // 0.01% of size, 0.1% of collateral
        require(entry == PX + PX * 50 / 1e6, "entry");
        require(h.reserved() == 2500e6 - margin, "reserve");
        require(h.treasuryFees() == 0.1e6 + 2e6, "treasury");
        ok();
    }

    function testWinIsPaidAndTaxed() public {
        uint256 pid = _open(A, true, 1000, 100e6, PX);
        _go(15);
        uint256 px = PX * 101 / 100;
        uint256 eq = uint256(h.equity(pid, px));
        uint256 b = u.balanceOf(A);
        _close(A, pid, px);
        require(u.balanceOf(A) - b == eq - (eq - 100e6) * 10 / 1e4, "payout");
        require(eq > 1000e6, "1% at 1000x is about 10x");
        require(h.reserved() == 0 && h.held() == 0, "left over");
        ok();
    }

    function testShortMirrors() public {
        uint256 pid = _open(A, false, 500, 100e6, PX);
        require(h.equity(pid, PX * 99 / 100) > 500e6 && h.equity(pid, PX * 101 / 100) < 0, "short");
        ok();
    }

    function testCapIsTheMost() public {
        uint256 pid = _open(A, true, 1000, 100e6, PX);
        vm.prank(K);
        vm.expectRevert("below cap");
        h.closeAtCap(pid, PX * 102 / 100, now_);
        uint256 b = u.balanceOf(A);
        vm.prank(K);
        h.closeAtCap(pid, PX * 104 / 100, now_); // the 15 second hold does not apply
        require(u.balanceOf(A) - b == 2500e6 - 2.4e6, "cap less tax");
        ok();
    }

    function testLiquidationAndRebateSplit() public {
        vm.prank(A);
        h.setReferrer(B);
        uint256 pid = _open(A, true, 1000, 100e6, PX);
        vm.prank(K);
        vm.expectRevert("healthy");
        h.liquidate(pid, PX, now_);
        uint256 b = u.balanceOf(A);
        vm.prank(K);
        h.liquidate(pid, PX * 999 / 1000, now_);
        require(u.balanceOf(A) - b == 2.5e6 && h.owed(B) == 2.5e6, "5% back, half to the referrer");
        ok();
        b = u.balanceOf(B);
        vm.prank(B);
        h.claim();
        require(u.balanceOf(B) - b == 2.5e6, "claim");
        ok();
    }

    function testNoRoomNoPosition() public {
        // 1,000 at 25x needs about 24,100 set aside and one side holds at most half the pool: two fit, the third does not
        uint256 b = u.balanceOf(A);
        _open(A, true, 1000, 1000e6, PX);
        _open(A, true, 1000, 1000e6, PX);
        uint256 n = h.nextPosition();
        _open(A, true, 1000, 1000e6, PX);
        require(h.nextPosition() == n && b - u.balanceOf(A) == 2000e6, "refunded");
        ok();
    }

    function testSlippageRefunds() public {
        vm.prank(A);
        uint256 id = h.requestOpen(A, 0, true, 500, 50e6, PX, address(0)); // the spread alone passes this bound
        _go(1);
        uint256 b = u.balanceOf(A);
        vm.prank(K);
        h.fill(id, PX, now_);
        require(u.balanceOf(A) - b == 50e6 && h.nextPosition() == 1, "refund");
        ok();
    }

    function testPriceRules() public {
        vm.prank(A);
        uint256 id = h.requestOpen(A, 0, true, 500, 50e6, PX * 2, address(0));
        vm.prank(K);
        vm.expectRevert("price before request");
        h.fill(id, PX, now_);
        vm.expectRevert("not keeper");
        h.fill(id, PX, now_ + 1);
        vm.expectRevert("too early");
        h.cancel(id);
        _go(31);
        vm.prank(K);
        vm.expectRevert("too late");
        h.fill(id, PX, now_);
        uint256 b = u.balanceOf(A);
        h.cancel(id); // anybody
        require(u.balanceOf(A) - b == 50e6, "home");
        uint256 pid = _open(A, true, 500, 50e6, PX);
        vm.prank(K);
        vm.expectRevert("price jump");
        h.liquidate(pid, PX * 94 / 100, now_);
        vm.prank(K);
        vm.expectRevert("price age");
        h.liquidate(pid, PX * 99 / 100, now_ + 3);
        _go(20);
        vm.prank(K);
        vm.expectRevert("price age");
        h.liquidate(pid, PX * 99 / 100, now_ - 16);
        ok();
    }

    function testHoldAndDoubleClose() public {
        uint256 pid = _open(A, true, 500, 50e6, PX);
        vm.prank(A);
        vm.expectRevert("min hold");
        h.requestClose(pid, 0);
        _go(15);
        vm.prank(B);
        vm.expectRevert("not yours");
        h.requestClose(pid, 0);
        vm.prank(A);
        uint256 id = h.requestClose(pid, PX * 2); // cannot fill
        vm.prank(A);
        vm.expectRevert("already closing");
        h.requestClose(pid, 0);
        _go(1);
        vm.prank(K);
        h.fill(id, PX, now_);
        _close(A, pid, PX); // and it can be asked again
        ok();
    }

    function testLiquidationClearsWaitingClose() public {
        uint256 pid = _open(A, true, 1000, 50e6, PX);
        _go(15);
        vm.prank(A);
        uint256 id = h.requestClose(pid, 0);
        vm.prank(K);
        h.liquidate(pid, PX * 99 / 100, now_);
        (address who,,,,,,,,,) = h.orders(id);
        require(who == address(0), "order left behind");
        ok();
    }

    function testAgentTradesButCannotTake() public {
        address key = address(0xCAFE);
        vm.deal(A, 1 ether);
        vm.prank(A);
        h.setAgent{value: 0.01 ether}(key, uint64(now_ + 1 days));
        require(key.balance == 0.01 ether, "gas");
        uint256 b = u.balanceOf(A);
        vm.prank(key);
        uint256 id = h.requestOpen(A, 0, true, 500, 50e6, PX * 2, B);
        require(h.referrerOf(A) == address(0), "a key cannot choose the referrer");
        _go(1);
        vm.prank(K);
        h.fill(id, PX, now_);
        _go(15);
        vm.prank(key);
        id = h.requestClose(1, 0);
        _go(1);
        vm.prank(K);
        h.fill(id, PX, now_);
        require(u.balanceOf(key) == 0 && u.balanceOf(A) > b - 5e6, "paid to the trader");
        _go(1 days);
        vm.prank(key);
        vm.expectRevert("not yours");
        h.requestOpen(A, 0, true, 500, 50e6, PX * 2, address(0));
        ok();
    }

    function testStaleSettle() public {
        uint256 pid = _open(A, true, 500, 50e6, PX);
        vm.prank(A);
        vm.expectRevert("feed is live");
        h.settleStale(pid);
        _go(1 days + 1);
        vm.prank(A);
        h.settleStale(pid);
        ok();
    }

    function testBlockedTraderDoesNotStopSettlement() public {
        uint256 pid = _open(A, true, 1000, 100e6, PX);
        vm.mockCallRevert(address(u), abi.encodeWithSelector(MockUSDC.transfer.selector, A), "blocked");
        vm.prank(K);
        h.closeAtCap(pid, PX * 104 / 100, now_);
        require(h.owed(A) == 2500e6 - 2.4e6, "waits");
        ok();
        vm.clearMockedCalls();
        vm.prank(A);
        h.claim();
        ok();
    }

    function testPoolExit() public {
        uint256 s = h.shares(LP);
        vm.prank(LP);
        h.requestExit(s);
        vm.prank(LP);
        vm.expectRevert("cooldown");
        h.withdraw(s);
        _go(1 days);
        _open(A, true, 1000, 1000e6, PX);
        vm.prank(LP);
        vm.expectRevert("set aside for open positions");
        h.withdraw(s);
        vm.prank(LP);
        h.withdraw(s / 2);
        ok();
        _go(2 days + 1);
        vm.prank(LP);
        vm.expectRevert("notice expired");
        h.withdraw(1e6);
    }

    function testFirstDepositCannotBeRobbed() public {
        House f = new House(address(u), K, T, h.terms(0));
        vm.prank(B);
        u.approve(address(f), type(uint256).max);
        vm.prank(A);
        u.approve(address(f), type(uint256).max);
        vm.prank(B);
        f.deposit(1);
        vm.prank(B);
        u.transfer(address(f), 10_000e6); // a gift does not move the share price
        vm.prank(A);
        f.deposit(100e6);
        require(f.assetsOf(A) > 99.99e6, "robbed");
    }

    function testOwnerLimits() public {
        vm.prank(A);
        vm.expectRevert("not owner");
        h.setPaused(true);
        vm.expectRevert("fees");
        h.addTerms(House.Terms(201, 50, 20, 10, 10, 800, 500, 2000, 25));
        vm.expectRevert("leverage");
        h.addMarket(1, 1001);
        uint256 pid = _open(A, true, 500, 50e6, PX);
        h.setPaused(true);
        h.setMarket(0, true, 500, 1000);
        h.addTerms(House.Terms(200, 200, 200, 100, 500, 2000, 0, 5000, 2));
        _go(15);
        uint256 e = uint256(h.equity(pid, PX));
        require(e >= 44.95e6 && e < 44.951e6, "open positions keep their terms"); // 50 less 2.55 of fee and tax, less the spread twice
        _close(A, pid, PX); // a pause never stops a close
        require(h.nextPosition() == 2 && h.held() == 0, "closed");
        ok();
    }

    /// Random sessions: every kind of move, solvency after each one, and at the end everybody can leave.
    function testFuzz_Session(uint256 seed) public {
        uint256 px = PX;
        for (uint256 i; i < 40; i++) {
            seed = uint256(keccak256(abi.encode(seed, i)));
            uint256 r = seed % 10;
            address w = (seed >> 8) % 2 == 0 ? A : B;
            _go(1 + ((seed >> 16) % ((seed >> 24) % 8 == 0 ? 9000 : 40)));
            if (h.market(0).lastPrice != 0) px = h.market(0).lastPrice; // the clamp is measured from what the chain last saw
            uint256 d = (seed >> 32) % 400; // up to 4% either way
            px = (seed >> 48) % 2 == 0 ? px + px * d / 1e4 : px - px * d / 1e4;
            if (r < 4) {
                _open(w, (seed >> 56) % 2 == 0, 500 + (seed >> 64) % 501, 5e6 + (seed >> 80) % 995e6, px);
            } else if (r < 5) {
                vm.prank(LP);
                h.deposit(1 + (seed >> 96) % 10_000e6);
            } else if (h.nextPosition() > 1) {
                uint256 pid = 1 + (seed >> 104) % (h.nextPosition() - 1);
                (address who,,,, uint64 at,,,,,, uint256 co) = h.positions(pid);
                if (who == address(0)) continue;
                if (r < 7) {
                    if (now_ < at + 15 || co != 0) continue;
                    _close(who, pid, px);
                } else {
                    vm.prank(K);
                    if (r == 7) try h.closeAtCap(pid, px, now_) {} catch {}
                    else try h.liquidate(pid, px, now_) {} catch {}
                }
            }
            ok();
        }
        for (uint256 pid = 1; pid < h.nextPosition(); pid++) {
            (address who,,,,,,,,,,) = h.positions(pid);
            if (who == address(0)) continue;
            _go(20);
            _close(who, pid, px);
        }
        ok();
        require(h.reserved() == 0 && h.held() == 0 && h.sideReserved(0, true) == 0 && h.sideReserved(0, false) == 0, "left over");
        uint256 s = h.shares(LP);
        vm.prank(LP);
        h.requestExit(s);
        _go(1 days);
        vm.prank(LP);
        h.withdraw(s);
        h.sweepFees();
        ok();
    }
}
