/**
 * The fee model behind a sized Lightning payout: what Flashnet is left to
 * convert from an exact-out deposit once our fee is taken as the backend
 * sizes it there, its inverse, and the least to enter so the invoice written
 * from it is one the route pays.
 */

import BigNumber from 'bignumber.js';

import {
    SIZED_PAYOUT_HEADROOM,
    convertedForSizedPayout,
    depositForConverted,
    sizedPayoutFloorUsdt,
} from '../../src/services/tron/sizedPayout';

// The terms the backend published on 2026-12-31: no Relay charge, a 1% margin
// and $1.10 of energy, both grossed up for the 20% Flashnet keeps, and
// nothing quoted under 15 USDT.
const live = { charge: '0.00', flatFee: '1.375', rateFee: '0.0125', minimum: '15' };
const charged = { ...live, charge: '2.47' };

describe('what Flashnet converts from an exact-out deposit', () => {
    it('takes the fee as the backend sizes it there, with the flat part on the estimate after the fee', () => {
        // Of 18 USDT, 16.252121 is left: the flat 1.375 is sized on the 16.25
        // Flashnet estimates it needs, then taken as a share of the whole 18,
        // so it costs more than 1.375 and less is left than the 16.4 a flat
        // deduction would leave.
        expect(convertedForSizedPayout('18', live)!.toFixed(6, BigNumber.ROUND_DOWN)).toBe('16.252121');
        // Relay's charge comes off what is left.
        expect(convertedForSizedPayout('18', charged)!.toFixed(6, BigNumber.ROUND_DOWN)).toBe('13.782121');
    });

    it('inverts exactly', () => {
        for (const deposit of ['6', '18', '40', '1000']) {
            const converted = convertedForSizedPayout(deposit, live)!;
            expect(depositForConverted(converted, live)!.toFixed(8)).toBe(new BigNumber(deposit).toFixed(8));
            const withCharge = convertedForSizedPayout(deposit, charged);
            if (withCharge) expect(depositForConverted(withCharge, charged)!.toFixed(8)).toBe(new BigNumber(deposit).toFixed(8));
        }
    });

    it('has no answer for a deposit the fee would eat, or an amount no deposit leaves', () => {
        expect(convertedForSizedPayout('5', live)).toBeNull();
        expect(convertedForSizedPayout('0', live)).toBeNull();
        expect(convertedForSizedPayout('abc', live)).toBeNull();
        expect(convertedForSizedPayout('18', { ...live, rateFee: '1' })).toBeNull();
        expect(depositForConverted('1', live)).toBeNull();
        expect(depositForConverted('0', live)).toBeNull();
    });
});

describe('the least to enter for a sized payout', () => {
    it('puts the headroom back on what Flashnet needs and grosses it up through the fee, to the cent', () => {
        // 2026-12-31: the route first priced 31,000 sats, for which Flashnet
        // wanted 17.926734 USDT before our fee.
        expect(SIZED_PAYOUT_HEADROOM).toBe(0.01);
        expect(sizedPayoutFloorUsdt('17.926734', live)).toBe('19.87');
    });

    it("applies the backend's minimum when it is the higher floor, or the only one known", () => {
        expect(sizedPayoutFloorUsdt(null, live)).toBe('16.75');
        expect(sizedPayoutFloorUsdt('10', live)).toBe('16.75');
        // The minimum is on the deposit after our fee, before the charge, so the charge does not move it.
        expect(sizedPayoutFloorUsdt(null, charged)).toBe('16.75');
    });

    it('has no floor when the terms allow no deposit', () => {
        expect(sizedPayoutFloorUsdt(null, { ...live, minimum: '1' })).toBeNull();
    });
});
