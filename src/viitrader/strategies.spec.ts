import { TickSnapshot } from './deriv-live-client';
import { getSbotStrategy, getVbotStrategy } from './strategies';

const makeSnapshot = (percentages: number[], counts = Array(10).fill(0)): TickSnapshot => ({
    symbol: 'R_10',
    quote: 100,
    epoch: 1,
    digits: [],
    counts,
    percentages,
    tickCount: 100,
    lastDigit: 0,
    pipSize: 2,
});

describe('Sbot signal rules', () => {
    it('uses the second most appearing digit and Over 3 recovery for Over 2', () => {
        const counts = [10, 30, 20, 12, 8, 5, 5, 4, 3, 3];
        const signal = getSbotStrategy(makeSnapshot([9, 8, 7, 20, 12, 10, 8, 8, 8, 10], counts));

        expect(signal).toMatchObject({ side: 'over', barrier: 2, recoveryBarrier: 3, entryDigit: 2 });
    });

    it('rejects a target digit at exactly ten percent', () => {
        expect(getSbotStrategy(makeSnapshot([10, 9, 8, 10, 10, 10, 10, 10, 10, 10]))).toBeUndefined();
    });

    it('uses Under 6 recovery for Under 7', () => {
        const signal = getSbotStrategy(makeSnapshot([10, 10, 10, 10, 10, 10, 10, 9, 8, 7]));

        expect(signal).toMatchObject({ side: 'under', barrier: 7, recoveryBarrier: 6 });
    });
});

describe('Vbot signal rules', () => {
    it('uses the least frequent target digit and Over 3 recovery', () => {
        const signal = getVbotStrategy(makeSnapshot([9.7, 9.2, 9.5, 10, 10, 10, 10, 10, 10, 10]));

        expect(signal).toMatchObject({ side: 'over', barrier: 2, recoveryBarrier: 3, entryDigit: 1 });
    });

    it('rejects a target digit at the 9.8 percent threshold', () => {
        expect(getVbotStrategy(makeSnapshot([9.8, 9, 9, 10, 10, 10, 10, 10, 10, 10]))).toBeUndefined();
    });

    it('selects Under 7 and Under 6 recovery when the upper digits qualify', () => {
        const signal = getVbotStrategy(makeSnapshot([10, 10, 10, 10, 10, 10, 10, 9.7, 9.4, 9.2]));

        expect(signal).toMatchObject({ side: 'under', barrier: 7, recoveryBarrier: 6, entryDigit: 9 });
    });
});
