import { TickSnapshot } from './deriv-live-client';

export type TradeSide = 'over' | 'under';
export type Strategy = {
    symbol: string;
    side: TradeSide;
    barrier: number;
    recoveryBarrier: number;
    entryDigit: number;
    percentages: number[];
};

const findSecondMostAppearingDigit = (counts: number[]) =>
    [...counts.keys()].sort((a, b) => counts[b] - counts[a] || a - b)[1] ?? 0;

export const getSbotStrategy = (snapshot: TickSnapshot): Strategy | undefined => {
    const { percentages, counts, symbol } = snapshot;
    const entryDigit = findSecondMostAppearingDigit(counts);
    if ([0, 1, 2].every(digit => percentages[digit] < 10)) {
        return { symbol, side: 'over', barrier: 2, recoveryBarrier: 3, entryDigit, percentages };
    }
    if ([7, 8, 9].every(digit => percentages[digit] < 10)) {
        return { symbol, side: 'under', barrier: 7, recoveryBarrier: 6, entryDigit, percentages };
    }
};

export const getVbotStrategy = (snapshot: TickSnapshot): Strategy | undefined => {
    const { percentages, symbol } = snapshot;
    if ([0, 1, 2].every(digit => percentages[digit] < 9.8)) {
        const entryDigit = [0, 1, 2].sort((a, b) => percentages[a] - percentages[b] || a - b)[0];
        return { symbol, side: 'over', barrier: 2, recoveryBarrier: 3, entryDigit, percentages };
    }
    if ([7, 8, 9].every(digit => percentages[digit] < 9.8)) {
        const entryDigit = [7, 8, 9].sort((a, b) => percentages[a] - percentages[b] || a - b)[0];
        return { symbol, side: 'under', barrier: 7, recoveryBarrier: 6, entryDigit, percentages };
    }
};
