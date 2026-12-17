import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { observer } from 'mobx-react-lite';
import { generateOAuthURL } from '@/components/shared';
import { api_base } from '@/external/bot-skeleton';
import { CONNECTION_STATUS } from '@/external/bot-skeleton/services/api/observables/connection-status-stream';
import { DBOT_TABS } from '@/constants/bot-contents';
import { useApiBase } from '@/hooks/useApiBase';
import { useStore } from '@/hooks/useStore';
import BotBuilder from '@/pages/bot-builder/bot-builder';
import RunPanel from '@/components/run-panel';
import { buildAiStrategyXml, type AiStrategy } from './ai-strategy-xml';
import './fresh-trading-workspace.scss';

type Tab = 'Dashboard' | 'Free Bots' | 'Analysis Tool' | 'AI Scanner' | 'Manual Trading' | 'Bulk Trade' | 'Transactions' | 'Charts' | 'Bot Builder' | 'Tutorials';
type Market = { symbol: string; name: string };
type Quote = { symbol: string; name: string; quote: number; lastDigit: number; pipSize: number; epoch: number };
type TradeContract = 'EVEN' | 'ODD' | 'OVER' | 'UNDER' | 'MATCHES' | 'DIFFERS';
type TradeResult = { symbol: string; contractId?: number; error?: string };
type LiveTransaction = { contractId: number; symbol: string; contractType: string; currency?: string; buyPrice?: number; payout?: number; profit?: number; status: string; entrySpot?: number; currentSpot?: number; exitSpot?: number };
const NAV: Tab[] = ['Dashboard', 'Free Bots', 'Analysis Tool', 'AI Scanner', 'Manual Trading', 'Bulk Trade', 'Transactions', 'Charts', 'Bot Builder', 'Tutorials'];
const FALLBACK: Market[] = [
    { symbol: 'R_10', name: 'Volatility 10 Index' }, { symbol: 'R_25', name: 'Volatility 25 Index' },
    { symbol: 'R_50', name: 'Volatility 50 Index' }, { symbol: 'R_75', name: 'Volatility 75 Index' },
    { symbol: 'R_100', name: 'Volatility 100 Index' },
    { symbol: '1HZ10V', name: 'Volatility 10 (1s) Index' }, { symbol: '1HZ25V', name: 'Volatility 25 (1s) Index' },
    { symbol: '1HZ50V', name: 'Volatility 50 (1s) Index' }, { symbol: '1HZ75V', name: 'Volatility 75 (1s) Index' },
    { symbol: '1HZ100V', name: 'Volatility 100 (1s) Index' }, { symbol: '1HZ150V', name: 'Volatility 150 (1s) Index' },
    { symbol: '1HZ200V', name: 'Volatility 200 (1s) Index' }, { symbol: '1HZ250V', name: 'Volatility 250 (1s) Index' },
    { symbol: '1HZ300V', name: 'Volatility 300 (1s) Index' }, { symbol: 'BOOM1000', name: 'Boom 1000 Index' },
    { symbol: 'CRASH1000', name: 'Crash 1000 Index' }, { symbol: 'stpRNG', name: 'Step Index' },
];

const SCAN_TICKS = 1000;
const EVEN_DIGITS = [0, 2, 4, 6, 8];
const ODD_DIGITS = [1, 3, 5, 7, 9];

const placeDerivTrade = async (config: { symbol: string; contract: TradeContract; stake: number; durationTicks: number; currency: string; prediction: number }) => {
    const api = api_base.api;
    if (!api) throw new Error('Deriv API is not connected. Please reconnect your account.');
    if (!Number.isFinite(config.stake) || config.stake < 0.35) throw new Error('Stake must be at least 0.35.');
    if (!Number.isInteger(config.durationTicks) || config.durationTicks < 1) throw new Error('Duration must be a whole number of ticks.');
    if (!Number.isInteger(config.prediction) || config.prediction < 0 || config.prediction > 9) throw new Error('Digit barrier must be between 0 and 9.');
    const sendRequest = api.send as unknown as (request: Record<string, unknown>) => Promise<any>;
    const contractTypes: Record<TradeContract, string> = {
        EVEN: 'DIGITEVEN', ODD: 'DIGITODD', OVER: 'DIGITOVER', UNDER: 'DIGITUNDER', MATCHES: 'DIGITMATCH', DIFFERS: 'DIGITDIFF',
    };
    const needsBarrier = ['OVER', 'UNDER', 'MATCHES', 'DIFFERS'].includes(config.contract);
    const proposalResponse = await sendRequest({
        proposal: 1,
        amount: config.stake,
        basis: 'stake',
        contract_type: contractTypes[config.contract],
        currency: config.currency,
        duration: config.durationTicks,
        duration_unit: 't',
        symbol: config.symbol,
        ...(needsBarrier ? { barrier: String(config.prediction) } : {}),
    }) as any;
    if (proposalResponse?.error) throw new Error(proposalResponse.error.message || 'Deriv could not create a trade proposal.');
    const proposal = proposalResponse?.proposal;
    if (!proposal?.id || !Number.isFinite(Number(proposal.ask_price))) throw new Error('Deriv returned an invalid trade proposal.');
    const buyResponse = await sendRequest({ buy: proposal.id, price: Number(proposal.ask_price) });
    if (buyResponse?.error) throw new Error(buyResponse.error.message || 'Deriv rejected the trade purchase.');
    if (!buyResponse?.buy?.contract_id) throw new Error('Deriv did not return a contract ID.');
    return buyResponse.buy;
};
const FreshTradingWorkspace = observer(() => {
    const { client, dashboard } = useStore();
    const { connectionStatus } = useApiBase();
    const loggedIn = Boolean(client?.is_logged_in && client?.loginid);
    const [tab, setTab] = useState<Tab>('Dashboard');
    const [quotes, setQuotes] = useState<Record<string, Quote>>({});
    const [digitHistory, setDigitHistory] = useState<Record<string, number[]>>({});
    const [quoteHistory, setQuoteHistory] = useState<Record<string, number[]>>({});
    const [marketRefresh, setMarketRefresh] = useState(0);
    const [scanMode, setScanMode] = useState<'OVER_UNDER' | 'EVEN_ODD'>('OVER_UNDER');
    const [hasScanned, setHasScanned] = useState(false);
    const [risk, setRisk] = useState({ takeProfit: '10', stopLoss: '20', stake: '1', durationTicks: '1' });
    const [loadError, setLoadError] = useState('');
    const [selected, setSelected] = useState('R_75');
    const [loginBusy, setLoginBusy] = useState(false);
    const [loginError, setLoginError] = useState('');
    const [tradeContract, setTradeContract] = useState<TradeContract>('EVEN');
    const [tradePrediction, setTradePrediction] = useState('2');
    const [bulkSymbols, setBulkSymbols] = useState<string[]>(['R_75']);
    const [tradeBusy, setTradeBusy] = useState(false);
    const [tradeStatus, setTradeStatus] = useState('');
    const [tradeResults, setTradeResults] = useState<TradeResult[]>([]);
    const [transactions, setTransactions] = useState<LiveTransaction[]>([]);
    const [lastTickAt, setLastTickAt] = useState<Record<string, number>>({});
    const [clockNow, setClockNow] = useState(() => Date.now());
    const watchedContractIds = React.useRef(new Set<number>());
    const contractSubscriptionIds = React.useRef(new Map<number, string>());
    const transactionSubscriptionIds = React.useRef(new Set<string>());

    useEffect(() => {
        if (!loggedIn || tab !== 'Analysis Tool') return undefined;
        setClockNow(Date.now());
        const timer = window.setInterval(() => setClockNow(Date.now()), 1000);
        return () => window.clearInterval(timer);
    }, [loggedIn, tab]);

    // The native Deriv Run Panel Reset confirmation also clears this workspace's
    // transaction list; it never sends a delete request to Deriv.
    useEffect(() => {
        const clearWorkspaceTransactions = () => {
            setTransactions([]);
            setTradeResults([]);
            setTradeStatus('');
        };
        window.addEventListener('simbavii:clear-workspace-transactions', clearWorkspaceTransactions);
        return () => window.removeEventListener('simbavii:clear-workspace-transactions', clearWorkspaceTransactions);
    }, []);

    useEffect(() => {
        setTransactions([]);
        setTradeResults([]);
        setTradeStatus('');
    }, [client?.loginid]);

    const markets = useMemo<Market[]>(() => {
        const raw = Array.isArray(api_base.active_symbols) ? api_base.active_symbols : [];
        const live = raw.filter((x: any) => /volatility|boom|crash|step/i.test(x.display_name ?? x.market_display_name ?? ''))
            .map((x: any) => ({ symbol: String(x.symbol ?? ''), name: String(x.display_name ?? x.market_display_name ?? x.symbol ?? '') }))
            .filter((x: Market) => x.symbol);
        return live.length ? live : FALLBACK;
    }, [connectionStatus, marketRefresh]);

    const login = useCallback(async () => {
        setLoginBusy(true);
        setLoginError('');
        try {
            const url = await generateOAuthURL();
            if (!url) throw new Error('Deriv login is unavailable. Check the Deriv App ID configuration.');
            window.location.assign(url);
        } catch (error) {
            setLoginError(error instanceof Error ? error.message : 'Unable to start Deriv login.');
            setLoginBusy(false);
        }
    }, []);

    useEffect(() => {
        const api = api_base.api;
        if (!loggedIn || connectionStatus !== CONNECTION_STATUS.OPENED || !api) return undefined;

        let disposed = false;
        const subscribedIds = new Set<string>();
        const historyReady = new Set<string>();
        const pendingLiveTicks: Record<string, Array<{ digit: number; quote: number; pipSize: number; epoch: number }>> = {};
        const symbols = [...new Set(markets.map(item => item.symbol).filter(Boolean))];
        const messageStream = api.onMessage?.();

        const appendLiveTick = (symbol: string, item: { digit: number; quote: number; pipSize: number; epoch: number }) => {
            setLastTickAt(current => ({ ...current, [symbol]: Date.now() }));
            setDigitHistory(current => ({
                ...current,
                [symbol]: [...(current[symbol] ?? []), item.digit].slice(-SCAN_TICKS),
            }));
            setQuoteHistory(current => ({
                ...current,
                [symbol]: [...(current[symbol] ?? []), item.quote].slice(-SCAN_TICKS),
            }));
            setQuotes(current => ({
                ...current,
                [symbol]: {
                    symbol,
                    name: markets.find(market => market.symbol === symbol)?.name ?? symbol,
                    quote: item.quote,
                    lastDigit: item.digit,
                    pipSize: item.pipSize,
                    epoch: item.epoch,
                },
            }));
        };

        const listener = messageStream?.subscribe((message: any) => {
            const data = message?.data ?? message;
            if (data?.msg_type === 'active_symbols') {
                setMarketRefresh(value => value + 1);
                return;
            }
            if (data?.msg_type !== 'tick' || !data.tick?.symbol) return;

            const tick = data.tick;
            const symbol = String(tick.symbol);
            const quote = Number(tick.quote);
            if (!Number.isFinite(quote)) return;
            const rawPipSize = Number(tick.pip_size);
            const pipSize = Number.isFinite(rawPipSize) ? Math.max(0, Math.min(8, rawPipSize)) : 2;
            const lastDigit = Number(quote.toFixed(pipSize).replace('.', '').replace('-', '').slice(-1));
            if (!Number.isInteger(lastDigit)) return;
            const item = { digit: lastDigit, quote, pipSize, epoch: Number(tick.epoch ?? Date.now() / 1000) };

            if (!historyReady.has(symbol)) {
                (pendingLiveTicks[symbol] ??= []).push(item);
                return;
            }
            appendLiveTick(symbol, item);
        });

        // Load the latest existing 1,000 Deriv ticks and attach to the live stream
        // in the same request, so the analysis does not restart its sample at zero.
        const subscribeToMarkets = async () => {
            for (const symbol of symbols) {
                if (disposed) break;
                try {
                    const response = await (api.send as unknown as (request: Record<string, unknown>) => Promise<any>)({
                        ticks_history: symbol,
                        count: SCAN_TICKS,
                        end: 'latest',
                        style: 'ticks',
                        subscribe: 1,
                    });
                    if (disposed) {
                        const lateId = response?.subscription?.id;
                        if (lateId) api.send({ forget: lateId });
                        break;
                    }
                    if (response?.error) {
                        console.warn('[Analysis Tool] Tick history subscription failed for', symbol, response.error.message);
                        historyReady.add(symbol);
                        continue;
                    }

                    const history = response?.history;
                    const prices: number[] = Array.isArray(history?.prices) ? history.prices.map(Number).filter(Number.isFinite) : [];
                    const times: number[] = Array.isArray(history?.times) ? history.times.map(Number) : [];
                    const rawPipSize = Number(response?.pip_size);
                    const pipSize = Number.isFinite(rawPipSize) ? Math.max(0, Math.min(8, rawPipSize)) : 2;
                    const seeded = prices.slice(-SCAN_TICKS).map((quote, index) => ({
                        quote,
                        digit: Number(quote.toFixed(pipSize).replace('.', '').replace('-', '').slice(-1)),
                        epoch: times[times.length - prices.slice(-SCAN_TICKS).length + index] ?? Date.now() / 1000,
                    })).filter(item => Number.isInteger(item.digit));

                    setDigitHistory(current => ({ ...current, [symbol]: seeded.map(item => item.digit).slice(-SCAN_TICKS) }));
                    setQuoteHistory(current => ({ ...current, [symbol]: seeded.map(item => item.quote).slice(-SCAN_TICKS) }));
                    const latest = seeded[seeded.length - 1];
                    if (latest) {
                        setQuotes(current => ({
                            ...current,
                            [symbol]: {
                                symbol,
                                name: markets.find(market => market.symbol === symbol)?.name ?? symbol,
                                quote: latest.quote,
                                lastDigit: latest.digit,
                                pipSize,
                                epoch: latest.epoch,
                            },
                        }));
                    }

                    const id = response?.subscription?.id;
                    if (id) subscribedIds.add(String(id));
                    historyReady.add(symbol);
                    const queuedTicks = pendingLiveTicks[symbol] ?? [];
                    queuedTicks.forEach(item => appendLiveTick(symbol, item));
                    delete pendingLiveTicks[symbol];
                } catch (error) {
                    if (!disposed) {
                        historyReady.add(symbol);
                        console.warn('[Analysis Tool] Tick history subscription failed for', symbol, error);
                    }
                }
            }
        };

        void subscribeToMarkets();

        return () => {
            disposed = true;
            listener?.unsubscribe?.();
            subscribedIds.forEach(id => {
                try { api.send({ forget: id }); } catch (error) {
                    console.warn('[Analysis Tool] Unable to stop tick subscription', error);
                }
            });
        };
    }, [loggedIn, connectionStatus, markets]);

    const subscribeToOpenContract = (contractId: number) => {
        if (watchedContractIds.current.has(contractId)) return;
        const api = api_base.api;
        if (!api) return;
        watchedContractIds.current.add(contractId);
        void (api.send as unknown as (request: Record<string, unknown>) => Promise<any>)({
            proposal_open_contract: 1, contract_id: contractId, subscribe: 1,
        }).then(response => {
            const subscriptionId = response?.subscription?.id;
            if (subscriptionId && !watchedContractIds.current.has(contractId)) {
                try { api.send({ forget: subscriptionId }); } catch (error) {
                    console.warn('[Transactions] Unable to close a late open-contract stream', error);
                }
                return;
            }
            if (subscriptionId) contractSubscriptionIds.current.set(contractId, String(subscriptionId));
            if (response?.error) {
                watchedContractIds.current.delete(contractId);
                console.warn('[Transactions] Open-contract subscription failed', response.error.message);
            }
        }).catch(error => {
            watchedContractIds.current.delete(contractId);
            console.warn('[Transactions] Open-contract subscription failed', error);
        });
    };

    // Subscribe to the account-wide Deriv transaction stream so the top-level
    // Transactions page includes DBot purchases as well as manual and bulk trades.
    useEffect(() => {
        const api = api_base.api;
        if (!loggedIn || connectionStatus !== CONNECTION_STATUS.OPENED || !api) return undefined;

        let disposed = false;
        const listener = api.onMessage?.()?.subscribe((message: any) => {
            const data = message?.data ?? message;
            if (data?.msg_type === 'transaction') {
                const transaction = data.transaction;
                const contractId = Number(transaction?.contract_id);
                if (transaction?.action === 'buy' && Number.isFinite(contractId) && contractId > 0) {
                    const symbol = String(transaction.underlying_symbol ?? transaction.symbol ?? transaction.underlying ?? 'Unknown market');
                    const contractType = String(transaction.contract_type ?? transaction.contract_type_name ?? 'Contract');
                    setTransactions(current => {
                        const existing = current.find(item => item.contractId === contractId);
                        const amount = Number(transaction.amount);
                        const buyPrice = Number.isFinite(amount) ? Math.abs(amount) : existing?.buyPrice;
                        const item: LiveTransaction = {
                            ...existing,
                            contractId,
                            symbol,
                            contractType,
                            currency: String(transaction.currency ?? existing?.currency ?? client.currency ?? 'USD'),
                            buyPrice,
                            payout: existing?.payout,
                            profit: existing?.profit ?? 0,
                            status: existing?.status ?? 'OPEN · WAITING FOR LIVE UPDATES',
                        };
                        return [item, ...current.filter(entry => entry.contractId !== contractId)].slice(0, 100);
                    });
                    subscribeToOpenContract(contractId);
                }
                return;
            }

            if (data?.msg_type === 'proposal_open_contract' && data.proposal_open_contract) {
                const contract = data.proposal_open_contract;
                const contractId = Number(contract.contract_id);
                if (!Number.isFinite(contractId) || contractId <= 0) return;
                setTransactions(current => {
                    const existing = current.find(item => item.contractId === contractId);
                    const numberOrFallback = (value: unknown, fallback?: number) => {
                        if (value === undefined || value === null || value === '') return fallback;
                        const parsed = Number(value);
                        return Number.isFinite(parsed) ? parsed : fallback;
                    };
                    const item: LiveTransaction = {
                        ...existing,
                        contractId,
                        symbol: String(contract.underlying_symbol ?? contract.underlying ?? contract.symbol ?? existing?.symbol ?? 'Unknown market'),
                        contractType: String(contract.contract_type ?? existing?.contractType ?? 'Contract'),
                        currency: String(contract.currency ?? existing?.currency ?? client.currency ?? 'USD'),
                        buyPrice: numberOrFallback(contract.buy_price, existing?.buyPrice),
                        payout: numberOrFallback(contract.payout, existing?.payout),
                        profit: numberOrFallback(contract.profit, existing?.profit ?? 0),
                        status: String(contract.status ?? existing?.status ?? 'OPEN'),
                        entrySpot: numberOrFallback(contract.entry_spot, existing?.entrySpot),
                        currentSpot: numberOrFallback(contract.current_spot, existing?.currentSpot),
                        exitSpot: numberOrFallback(contract.exit_spot, existing?.exitSpot),
                    };
                    return [item, ...current.filter(entry => entry.contractId !== contractId)].slice(0, 100);
                });

                if (contract.status && contract.status !== 'open') {
                    const subscriptionId = contractSubscriptionIds.current.get(contractId);
                    if (subscriptionId) {
                        try { api.send({ forget: subscriptionId }); } catch (error) {
                            console.warn('[Transactions] Unable to close completed contract stream', error);
                        }
                    }
                    contractSubscriptionIds.current.delete(contractId);
                    watchedContractIds.current.delete(contractId);
                }
            }
        });

        void (api.send as unknown as (request: Record<string, unknown>) => Promise<any>)({
            transaction: 1, subscribe: 1,
        }).then(response => {
            const subscriptionId = response?.subscription?.id;
            if (!subscriptionId) return;
            if (disposed) api.send({ forget: subscriptionId });
            else transactionSubscriptionIds.current.add(String(subscriptionId));
        }).catch(error => console.warn('[Transactions] Account transaction stream failed', error));

        return () => {
            disposed = true;
            listener?.unsubscribe?.();
            transactionSubscriptionIds.current.forEach(id => {
                try { api.send({ forget: id }); } catch (error) {
                    console.warn('[Transactions] Unable to stop account transaction stream', error);
                }
            });
            transactionSubscriptionIds.current.clear();
            contractSubscriptionIds.current.forEach(id => {
                try { api.send({ forget: id }); } catch (error) {
                    console.warn('[Transactions] Unable to stop open-contract stream', error);
                }
            });
            contractSubscriptionIds.current.clear();
            watchedContractIds.current.clear();
        };
    }, [loggedIn, connectionStatus, client?.loginid]);

    const watchTrade = (trade: any, symbol: string, contract: TradeContract) => {
        const contractId = Number(trade.contract_id);
        if (!contractId) return;
        setTransactions(current => [{
            contractId, symbol, contractType: contract, currency: client.currency || 'USD', buyPrice: Number(trade.buy_price),
            payout: Number(trade.payout), profit: 0, status: 'OPEN · WAITING FOR LIVE UPDATES',
        }, ...current.filter(item => item.contractId !== contractId)].slice(0, 100));
        subscribeToOpenContract(contractId);
    };

    const quoteList = useMemo(() => markets.map(x => quotes[x.symbol]).filter(Boolean), [markets, quotes]);
    const selectedQuote = quotes[selected] ?? quoteList[0];
    const selectedFeedIsFresh = connectionStatus === CONNECTION_STATUS.OPENED && typeof lastTickAt[selected] === 'number' && clockNow - lastTickAt[selected] < 15000;
    const selectedDigits = digitHistory[selected] ?? [];
    const selectedDigitCounts = selectedDigits.reduce((totals, digit) => { totals[digit] += 1; return totals; }, Array(10).fill(0) as number[]);
    const selectedDigitPercentages = selectedDigitCounts.map(count => selectedDigits.length ? count * 100 / selectedDigits.length : 0);
    const selectedLastDigit = quotes[selected]?.lastDigit;
    const selectedTickHistory = selectedDigits.slice(-24).reverse();
    const evenPercent = selectedDigits.length ? selectedDigits.filter(digit => digit % 2 === 0).length * 100 / selectedDigits.length : 0;
    const oddPercent = selectedDigits.length ? 100 - evenPercent : 0;
    const overPercent = selectedDigits.length ? selectedDigits.filter(digit => digit > 4).length * 100 / selectedDigits.length : 0;
    const underPercent = selectedDigits.length ? 100 - overPercent : 0;
    const selectedQuoteHistory = quoteHistory[selected] ?? [];
    const chartValues = selectedQuoteHistory.slice(-80);
    const chartMin = chartValues.length ? Math.min(...chartValues) : 0;
    const chartMax = chartValues.length ? Math.max(...chartValues) : 0;
    const chartRange = Math.max(chartMax - chartMin, Number.EPSILON);
    const chartPoints = chartValues.map((quote, index) => {
        const x = chartValues.length > 1 ? index * (800 / (chartValues.length - 1)) : 400;
        const y = 220 - ((quote - chartMin) / chartRange) * 200;
        return `${x.toFixed(1)},${y.toFixed(1)}`;
    }).join(' ');
    const quoteMoves = selectedQuoteHistory.slice(1).map((quote, index) => quote - selectedQuoteHistory[index]);
    const riseCount = quoteMoves.filter(change => change > 0).length;
    const fallCount = quoteMoves.filter(change => change < 0).length;
    const movementTotal = riseCount + fallCount;
    const risePercent = movementTotal ? riseCount * 100 / movementTotal : 0;
    const fallPercent = movementTotal ? fallCount * 100 / movementTotal : 0;
    const volatilityMarkets = markets.filter(x => /volatility/i.test(x.name));
    const scanRows = volatilityMarkets.map(market => {
        const samples = digitHistory[market.symbol] ?? [];
        const counts = samples.reduce((totals, digit) => { totals[digit] += 1; return totals; }, Array(10).fill(0) as number[]);
        const p = counts.map(count => samples.length ? count * 100 / samples.length : 0);
        const lowOdd = ODD_DIGITS.map(digit => ({ digit, pct: p[digit] })).sort((a, b) => a.pct - b.pct)[0];
        const lowEven = EVEN_DIGITS.map(digit => ({ digit, pct: p[digit] })).sort((a, b) => a.pct - b.pct)[0];
        const highOddDigit = ODD_DIGITS.map(digit => ({ digit, pct: p[digit] })).sort((a, b) => b.pct - a.pct)[0];
        const highEvenDigit = EVEN_DIGITS.map(digit => ({ digit, pct: p[digit] })).sort((a, b) => b.pct - a.pct)[0];
        const middle = [3, 4, 5, 6, 7, 8].map(digit => ({ digit, pct: p[digit] })).sort((a, b) => b.pct - a.pct)[1];
        const hasSamples = samples.length >= 100;
        const over = hasSamples && p[0] < 10 && p[1] < 10 && p[2] < 10 && [7, 8, 9].every(d => p[d] > 10.5);
        const under = hasSamples && [7, 8, 9].every(d => p[d] < 10) && [0, 1, 2].every(d => p[d] > 10.5);
        const even = hasSamples && highOddDigit.pct >= 11.5 && lowOdd.pct < highOddDigit.pct;
        const odd = hasSamples && highEvenDigit.pct >= 11.5 && lowEven.pct < highEvenDigit.pct;
        const ready = scanMode === 'OVER_UNDER' ? over || under : even || odd;
        return { ...market, samples: samples.length, p, lowOdd, lowEven, highOddDigit, highEvenDigit, middle, over, under, even, odd, ready };
    });
    const bestScanRow = scanRows.filter(row => row.ready).sort((a, b) => {
        const score = (row: (typeof scanRows)[number]) => scanMode === 'OVER_UNDER'
            ? Math.max(row.over ? Math.min(10 - row.p[0], 10 - row.p[1], 10 - row.p[2], row.p[7] - 10.5, row.p[8] - 10.5, row.p[9] - 10.5) : -1,
                row.under ? Math.min(10 - row.p[7], 10 - row.p[8], 10 - row.p[9], row.p[0] - 10.5, row.p[1] - 10.5, row.p[2] - 10.5) : -1)
            : Math.max(row.even ? row.highOddDigit.pct - 11.5 : -1, row.odd ? row.highEvenDigit.pct - 11.5 : -1);
        return score(b) - score(a);
    })[0];
    const executeManualTrade = async () => {
        setTradeBusy(true);
        setTradeStatus('Requesting a trade proposal from Deriv…');
        setTradeResults([]);
        try {
            const result = await placeDerivTrade({ symbol: selected, contract: tradeContract, stake: Number(risk.stake), durationTicks: Number(risk.durationTicks), currency: client.currency || 'USD', prediction: Number(tradePrediction) });
            setTradeResults([{ symbol: selected, contractId: result.contract_id }]);
            watchTrade(result, selected, tradeContract);
            setTradeStatus(`Trade purchased successfully. Contract ID: ${result.contract_id}`);
        } catch (error) {
            setTradeStatus(error instanceof Error ? error.message : 'Trade could not be placed.');
        } finally { setTradeBusy(false); }
    };

    const executeSignalTrade = async (row: (typeof scanRows)[number], strategy: AiStrategy, entryDigit: number) => {
        if (quotes[row.symbol]?.lastDigit !== entryDigit) {
            setTradeStatus(`Waiting for entry digit ${entryDigit} on ${row.symbol}. No trade was placed.`);
            return;
        }
        setTradeBusy(true);
        setTradeStatus('Submitting the AI scanner signal to Deriv…');
        try {
            const contract: TradeContract = strategy === 'OVER2' ? 'OVER' : strategy === 'UNDER7' ? 'UNDER' : strategy;
            const prediction = strategy === 'OVER2' ? 2 : strategy === 'UNDER7' ? 7 : Number(tradePrediction);
            const result = await placeDerivTrade({ symbol: row.symbol, contract, stake: Number(risk.stake), durationTicks: Number(risk.durationTicks), currency: client.currency || 'USD', prediction });
            watchTrade(result, row.symbol, contract);
            setTradeStatus(`Signal trade purchased on ${row.symbol}. Contract ID: ${result.contract_id}`);
        } catch (error) {
            setTradeStatus(error instanceof Error ? error.message : 'Signal trade could not be placed.');
        } finally { setTradeBusy(false); }
    };

    const executeBulkTrades = async () => {
        if (!bulkSymbols.length) { setTradeStatus('Select at least one market.'); return; }
        if (!window.confirm(`Place ${bulkSymbols.length} separate ${tradeContract} trade(s) using ${risk.stake} ${client.currency || 'USD'} each?`)) return;
        setTradeBusy(true);
        setTradeResults([]);
        setTradeStatus('Placing trades through your connected Deriv account…');
        const results: TradeResult[] = [];
        for (const symbol of bulkSymbols) {
            try {
                const result = await placeDerivTrade({ symbol, contract: tradeContract, stake: Number(risk.stake), durationTicks: Number(risk.durationTicks), currency: client.currency || 'USD', prediction: Number(tradePrediction) });
                results.push({ symbol, contractId: result.contract_id });
                watchTrade(result, symbol, tradeContract);
            } catch (error) {
                results.push({ symbol, error: error instanceof Error ? error.message : 'Trade failed.' });
            }
            setTradeResults([...results]);
        }
        const successful = results.filter(item => item.contractId).length;
        setTradeStatus(`Bulk execution finished: ${successful} of ${results.length} trades purchased.`);
        setTradeBusy(false);
    };

    const chooseTab = (next: Tab) => {
        setTab(next);
        if (next === 'Bot Builder') dashboard.setActiveTab(DBOT_TABS.BOT_BUILDER);
    };

    const loadSignalIntoBot = (row: (typeof scanRows)[number], strategy: AiStrategy, entryDigit: number) => {
        setLoadError('');
        try {
            const xml = buildAiStrategyXml({
                strategy,
                symbol: row.symbol,
                entryDigit,
                takeProfit: Number(risk.takeProfit),
                stopLoss: Number(risk.stopLoss),
                stake: Number(risk.stake),
                durationTicks: Number(risk.durationTicks),
                currency: client.currency || 'USD',
            });
            setTab('Bot Builder');
            dashboard.setActiveTab(DBOT_TABS.BOT_BUILDER);
            window.setTimeout(() => {
                window.dispatchEvent(new CustomEvent('simbavii:load-ai-bot', {
                    detail: { xml, fileName: `SIMBAVII ${strategy} ${row.symbol}` },
                }));
            }, 450);
        } catch (error) {
            setLoadError(error instanceof Error ? error.message : 'Unable to create this Blockly strategy.');
        }
    };

    if (!loggedIn) return (
        <main className='fresh-platform fresh-landing'>
            <div className='fresh-glow fresh-glow-gold' /><div className='fresh-glow fresh-glow-pink' />
            <header className='fresh-landing-header'>
                <a className='fresh-brand' href='/'><b>S</b><span>SIMBAVII<span>TRADER</span></span></a>
                <div className='fresh-connection'><i className={connectionStatus === CONNECTION_STATUS.OPENED ? 'online' : ''} />{connectionStatus === CONNECTION_STATUS.OPENED ? 'DERIV API CONNECTED' : 'CONNECTING TO DERIV'}</div>
                <button className='fresh-login fresh-login-small' onClick={login} disabled={loginBusy}>{loginBusy ? 'CONNECTING…' : 'LOGIN WITH DERIV'}</button>
            </header>
            <section className='fresh-hero'>
                <div className='fresh-hero-copy'>
                    <span className='fresh-eyebrow'>THE ALL-IN-ONE SYNTHETIC TRADING PLATFORM</span>
                    <h1>Trade smarter.<br /><em>See every signal.</em></h1>
                    <p>One workspace for Synthetic Indices analysis, free bots, market scanning and trading tools. Connect your Deriv account to get started.</p>
                    <div className='fresh-hero-actions'><button className='fresh-login' onClick={login} disabled={loginBusy}>{loginBusy ? 'CONNECTING…' : 'LOGIN WITH DERIV'} <b>↗</b></button><small>Secure connection through Deriv OAuth</small></div>
                    {loginError && <div className='fresh-error' role='alert'>{loginError}</div>}
                    <div className='fresh-metrics'><div><b>01</b><small>ONE WORKSPACE</small></div><div><b>LIVE</b><small>MARKET DATA</small></div><div><b>24/7</b><small>SYNTHETIC MARKETS</small></div></div>
                </div>
                <div className='fresh-hero-visual'>
                    <div className='fresh-orbit one' /><div className='fresh-orbit two' />
                    <div className='fresh-market-preview'><div className='fresh-preview-top'><span>MARKET OVERVIEW</span><b>● LIVE</b></div><strong>75<span>.00</span></strong><small>VOLATILITY INDEX</small>
                        <svg viewBox='0 0 420 130' aria-hidden='true'><path d='M0 105 C28 96 34 65 60 75 S92 109 116 76 S154 26 178 53 S208 95 235 60 S268 30 292 50 S325 84 348 42 S390 27 420 10' /></svg>
                        <div className='fresh-preview-bottom'><span>LIVE MARKET FEED</span><span>DERIV WEBSOCKET</span></div>
                    </div>
                    <span className='fresh-chip chip-gold'>ANALYSIS TOOL</span><span className='fresh-chip chip-pink'>AI SCANNER</span><span className='fresh-chip chip-yellow'>FREE BOTS</span>
                </div>
            </section>
            <section className='fresh-features'><span className='fresh-eyebrow'>BUILT FOR SYNTHETIC INDICES</span><h2>Everything you need.<br /><em>In one place.</em></h2>
                <div className='fresh-feature-grid'>
                    <article><b>01</b><h3>Analysis Tool</h3><p>Read live ticks, digit activity and market movement.</p></article>
                    <article><b>02</b><h3>AI Scanner</h3><p>Monitor selected Synthetic Indices with transparent scan rules.</p></article>
                    <article><b>03</b><h3>Free Bots</h3><p>Explore downloadable bot strategies and Blockly workflows.</p></article>
                    <article><b>04</b><h3>Trading Tools</h3><p>Access manual trading, bulk trade and chart workspaces.</p></article>
                </div>
            </section>
            <footer className='fresh-footer'><b>SIMBAVII TRADER</b><span>Independent tools for Deriv traders. Trading involves risk.</span></footer>
        </main>
    );

    return (
        <>
        <main className='fresh-platform fresh-app'>
            <aside className='fresh-sidebar'>
                <a className='fresh-brand' href='/'><b>S</b><span>SIMBAVII<span>TRADER</span></span></a>
                <small className='fresh-sidebar-title'>WORKSPACE</small>
                <nav>{NAV.map((item, i) => <button key={item} className={tab === item ? 'active' : ''} onClick={() => chooseTab(item)}><i>{String(i + 1).padStart(2, '0')}</i>{item}{tab === item && <b />}</button>)}</nav>
                <div className='fresh-sidebar-account'><span><i /> DERIV WEBSOCKET</span><small>CONNECTED ACCOUNT</small><strong>{client.loginid}</strong><em>{client.currency || 'Deriv account'}</em></div>
            </aside>
            <section className='fresh-app-main'>
                <header className='fresh-app-header'><div><small>SIMBAVII TRADER / WORKSPACE</small><h1>{tab}</h1></div><span className='fresh-api-pill'><i />{connectionStatus === CONNECTION_STATUS.OPENED ? 'LIVE API' : 'RECONNECTING'}</span></header>
                {tab === 'Transactions' ? <section className='fresh-tool-panel fresh-transactions'><small>LIVE DERIV CONTRACT UPDATES</small><h2>Transactions</h2><p>Live Deriv account purchases appear here, including native DBot, Manual Trading, Bulk Trade and AI Scanner contracts. Contract status and profit or loss update from Deriv.</p>
                    {transactions.length ? <div className='fresh-transaction-list'>{transactions.map(item => <article key={item.contractId}>
                        <header><b>{item.contractType} · {item.symbol}</b><strong className={item.profit !== undefined && item.profit > 0 ? 'is-profit' : item.profit !== undefined && item.profit < 0 ? 'is-loss' : ''}>{item.profit === undefined ? '—' : (item.profit > 0 ? '+' : '') + item.profit.toFixed(2)} {item.currency || client.currency || 'USD'}</strong></header>
                        <div><span>CONTRACT ID</span><b>{item.contractId}</b></div><div><span>STATUS</span><b>{item.status}</b></div>
                        <div><span>BUY PRICE</span><b>{Number.isFinite(item.buyPrice) ? item.buyPrice!.toFixed(2) : '—'}</b></div><div><span>PAYOUT</span><b>{Number.isFinite(item.payout) ? item.payout!.toFixed(2) : '—'}</b></div>
                        <div><span>ENTRY SPOT</span><b>{Number.isFinite(item.entrySpot) ? item.entrySpot : '—'}</b></div><div><span>CURRENT / EXIT</span><b>{Number.isFinite(item.exitSpot) ? item.exitSpot : Number.isFinite(item.currentSpot) ? item.currentSpot : '—'}</b></div>
                    </article>)}</div> : <div className='fresh-empty'>No trades yet. Run a trade and its transaction will appear here.</div>}
                </section> :
                tab === 'Bot Builder' ? null :
                tab === 'Dashboard' ? <>
                    <section className='fresh-welcome'><div><small>YOUR TRADING COMMAND CENTRE</small><h2>Welcome back.</h2><p>Your Deriv account is connected. Choose a tool to begin.</p></div><b>S</b></section>
                    <div className='fresh-section-title'><h2>Market watch</h2><small>LIVE TICKS FROM DERIV</small></div>
                    <div className='fresh-market-grid'>{markets.slice(0, 8).map(item => { const q = quotes[item.symbol]; return <button key={item.symbol} onClick={() => { setSelected(item.symbol); setTab('Analysis Tool'); }}><span>{item.name}</span><strong>{q ? q.quote.toFixed(q.pipSize) : 'Waiting for tick…'}</strong><small>{q ? 'LAST DIGIT  ' + q.lastDigit : item.symbol}</small></button>; })}</div>
                    <div className='fresh-section-title'><h2>Explore tools</h2><small>SELECT A WORKSPACE</small></div>
                    <div className='fresh-tool-grid'>{NAV.filter(x => x !== 'Dashboard').map((item, i) => <button key={item} onClick={() => chooseTab(item)}><i>{String(i + 1).padStart(2, '0')}</i><b>{item}</b><span>↗</span></button>)}</div>
                </> :
                tab === 'Analysis Tool' ? <section className='fresh-tool-panel fresh-analysis-tool fresh-analysis-reference'>
                    <div className='reference-analysis-top'><div><small>LIVE ANALYSIS</small><h2>Digit Distribution</h2></div><label>TICKS <select value={1000} aria-label='Ticks sample'><option value='1000'>1000</option></select></label></div>
                    <div className='reference-analysis-summary'><div><small>SELECTED MARKET</small><strong>{markets.find(x => x.symbol === selected)?.name ?? selected}</strong><em>{selected}</em></div><div><small>CURRENT PRICE</small><strong>{selectedQuote ? selectedQuote.quote.toFixed(selectedQuote.pipSize) : 'Waiting…'}</strong></div></div>
                    <label className='reference-market-select'>CHANGE MARKET <select value={selected} onChange={e => setSelected(e.target.value)}>{markets.map(x => <option key={x.symbol} value={x.symbol}>{x.name}</option>)}</select></label>
                    <div className='reference-digit-grid'>{selectedDigitPercentages.map((pct, digit) => <div className={selectedLastDigit === digit ? 'is-last-digit' : ''} key={digit}><span>{digit}</span><b>{pct.toFixed(1)}%</b><i>{selectedLastDigit === digit ? '▲' : ''}</i></div>)}</div>
                    <div className='reference-recent-digits'>{selectedTickHistory.length ? selectedTickHistory.slice(0, 10).map((digit, index) => <span className={index === 0 ? 'current' : ''} key={index}>{digit}</span>) : <em>Waiting for live Deriv ticks…</em>}</div>
                    <div className='reference-percentage-bars'>
                        <div><span>EVEN <b>{evenPercent.toFixed(1)}%</b></span><span>ODD <b>{oddPercent.toFixed(1)}%</b></span><i><b style={{width: evenPercent + '%'}}/></i></div>
                        <div><span>RISE <b>{risePercent.toFixed(1)}%</b></span><span>FALL <b>{fallPercent.toFixed(1)}%</b></span><i><b style={{width: risePercent + '%'}}/></i></div>
                        <div><span>OVER 4 <b>{overPercent.toFixed(1)}%</b></span><span>UNDER 5 <b>{underPercent.toFixed(1)}%</b></span><i><b style={{width: overPercent + '%'}}/></i></div>
                    </div>
                    <div className='reference-analysis-foot'><span>{selectedDigits.length}/1000 TICKS COLLECTED</span><span>{selectedFeedIsFresh ? '● DERIV LIVE FEED' : connectionStatus === CONNECTION_STATUS.OPENED ? '○ WAITING FOR LIVE TICK' : '○ DERIV DISCONNECTED'}</span></div>
                    <p className='reference-disclaimer'>The red arrow identifies the latest tick's last digit. Percentages describe collected historical ticks; they do not predict or guarantee the next result.</p>
                </section> :
                tab === 'AI Scanner' ? <section className='fresh-tool-panel fresh-ai-scanner fresh-ai-compact'>
                    <small>VOLATILITY MARKET SCANNER</small>
                    <h2>AI Scanner</h2>
                    <p>Select SCAN to compare Volatility indices against the scanner rules.</p>
                    <div className='fresh-ai-controls'>
                        <div className='fresh-mode-switch'>
                            <button className={scanMode === 'OVER_UNDER' ? 'active' : ''} onClick={() => { setScanMode('OVER_UNDER'); setHasScanned(false); }}>OVER / UNDER</button>
                            <button className={scanMode === 'EVEN_ODD' ? 'active' : ''} onClick={() => { setScanMode('EVEN_ODD'); setHasScanned(false); }}>EVEN / ODD</button>
                        </div>
                        <button className='fresh-ai-scan-button' onClick={() => setHasScanned(true)} disabled={connectionStatus !== CONNECTION_STATUS.OPENED}>⌕ SCAN VOLATILITY</button>
                    </div>
                    <div className='fresh-ai-quick-settings'>
                        <label>STAKE ({client.currency || 'USD'})<input type='number' min='0.35' step='0.01' value={risk.stake} onChange={e => setRisk(v => ({ ...v, stake: e.target.value }))}/></label>
                        <label>TICKS PER TRADE<input type='number' min='1' step='1' value={risk.durationTicks} onChange={e => setRisk(v => ({ ...v, durationTicks: e.target.value }))}/></label>
                    </div>
                    {hasScanned && bestScanRow ? <article className='fresh-ai-best-result'>
                        <small>STRONGEST MATCH FOUND</small><h3>{bestScanRow.name}</h3>
                        <div><span>MARKET</span><b>{bestScanRow.symbol}</b></div>
                        <div><span>SAMPLE</span><b>{bestScanRow.samples}/1000 ticks</b></div>
                        <div><span>STRATEGY</span><b>{scanMode === 'OVER_UNDER' ? bestScanRow.over ? 'OVER 2' : 'UNDER 7' : bestScanRow.even ? 'EVEN' : 'ODD'}</b></div>
                        <div><span>LIVE LAST DIGIT</span><b>{quotes[bestScanRow.symbol]?.lastDigit ?? 'Waiting…'}</b></div>
                        <div className='fresh-ai-result-actions'>
                            {scanMode === 'OVER_UNDER' && bestScanRow.over && <button className='fresh-load-signal' onClick={() => loadSignalIntoBot(bestScanRow, 'OVER2', bestScanRow.middle.digit)}>LOAD BOT · OVER 2</button>}
                            {scanMode === 'OVER_UNDER' && bestScanRow.under && <button className='fresh-load-signal' onClick={() => loadSignalIntoBot(bestScanRow, 'UNDER7', bestScanRow.middle.digit)}>LOAD BOT · UNDER 7</button>}
                            {scanMode === 'EVEN_ODD' && bestScanRow.even && <button className='fresh-load-signal' onClick={() => loadSignalIntoBot(bestScanRow, 'EVEN', bestScanRow.lowOdd.digit)}>LOAD BOT · EVEN</button>}
                            {scanMode === 'EVEN_ODD' && bestScanRow.odd && <button className='fresh-load-signal' onClick={() => loadSignalIntoBot(bestScanRow, 'ODD', bestScanRow.lowEven.digit)}>LOAD BOT · ODD</button>}
                        </div>
                        <p>This market best matches the selected rules in the available sample. This is not a guarantee of profit; test on a Demo account first.</p>
                    </article> : hasScanned ? <div className='fresh-empty'>No Volatility market currently meets every scanner condition. Wait for more ticks, then select SCAN again.</div> : <div className='fresh-empty'>Scanner is ready. Select SCAN to find the strongest market match.</div>}
                    {loadError && <div className='fresh-error' role='alert'>{loadError}</div>}
                    {connectionStatus !== CONNECTION_STATUS.OPENED && <div className='fresh-trade-status'>Unganisha Deriv account ili scanner ipokee live ticks.</div>}
                    <div className='fresh-scan-footnote'>Martingale: OFF · Fixed stake · No automatic trades. Scanner uses historical tick frequencies and cannot guarantee a profitable result.</div>
                </section> :
                tab === 'Free Bots' ? <section className='fresh-tool-panel fresh-free-bots'><small>NATIVE DERIV BOT BUILDER STRATEGIES</small><h2>Free Bots</h2><p>Use downloadable Blockly strategies only after checking the blocks, stake, duration and risk controls in the original Deriv Bot Builder.</p>
                    <article className='fresh-ai-best-result'>
                        <small>HIGH TICK + LOW TICK · NATIVE DBOT LIMITATION</small><h3>SIMBAVII · Paired High / Low</h3>
                        <div><span>REQUESTED MARKET</span><b>Volatility 100 (1s)</b></div>
                        <div><span>REQUESTED CONTRACTS</span><b>High Tick and Low Tick together</b></div>
                        <div><span>RISK SETTINGS</span><b>USD 1 per leg · 5 ticks · TP USD 10 · SL USD 20 · No Martingale</b></div>
                        <p><strong>Important:</strong> Native Deriv DBot allows one purchase action per bot cycle. Its “Both” option lets the bot choose High Tick or Low Tick through conditions; it does not submit both purchases simultaneously. I removed the earlier XML draft because its two purchase blocks cannot execute as a true simultaneous pair in the native engine.</p>
                        <div className='fresh-ai-result-actions'>
                            <a className='fresh-load-signal' href='/free-bots/high-tick-only.xml' download='SIMBAVII-High-Tick.xml'>DOWNLOAD HIGH TICK XML</a>
                            <a className='fresh-load-signal' href='/free-bots/low-tick-only.xml' download='SIMBAVII-Low-Tick.xml'>DOWNLOAD LOW TICK XML</a>
                            <button className='fresh-load-signal' onClick={() => chooseTab('Bot Builder')}>OPEN NATIVE BOT BUILDER</button>
                            <button className='fresh-load-signal' onClick={() => chooseTab('Manual Trading')}>OPEN MANUAL TRADING</button>
                        </div>
                        <p>Each XML contains one purchase block and passes the XML structure check. Import it into the native Deriv Bot Builder and verify it on Demo before live use. These files do not place High Tick and Low Tick simultaneously. A paired High/Low trader needs a separate SIMBAVII API workflow with explicit confirmation and fixed-risk controls.</p>
                    </article></section> :
                tab === 'Manual Trading' ? <section className='fresh-tool-panel fresh-trade-panel'><small>CONNECTED DERIV ACCOUNT</small><h2>Manual Trading</h2><p>Place a single trade using your authenticated Deriv WebSocket connection. Every purchase requires an explicit button press.</p><label>MARKET</label><select value={selected} onChange={e => setSelected(e.target.value)}>{markets.map(x => <option key={x.symbol} value={x.symbol}>{x.name}</option>)}</select><div className='fresh-trade-fields'><label>CONTRACT TYPE<select value={tradeContract} onChange={e => setTradeContract(e.target.value as TradeContract)}><option value='EVEN'>Even</option><option value='ODD'>Odd</option><option value='OVER'>Over</option><option value='UNDER'>Under</option><option value='MATCHES'>Matches</option><option value='DIFFERS'>Differs</option></select></label><label>STAKE ({client.currency || 'USD'})<input type='number' min='0.35' step='0.01' value={risk.stake} onChange={e => setRisk(v => ({ ...v, stake: e.target.value }))}/></label><label>DURATION (TICKS)<input type='number' min='1' step='1' value={risk.durationTicks} onChange={e => setRisk(v => ({ ...v, durationTicks: e.target.value }))}/></label>{['OVER','UNDER','MATCHES','DIFFERS'].includes(tradeContract) && <label>DIGIT / BARRIER<input type='number' min='0' max='9' step='1' value={tradePrediction} onChange={e => setTradePrediction(e.target.value)}/></label>}</div><button className='fresh-trade-action' disabled={tradeBusy || connectionStatus !== CONNECTION_STATUS.OPENED} onClick={executeManualTrade}>{tradeBusy ? 'PLACING TRADE…' : 'BUY CONTRACT'}</button>{tradeStatus && <div className='fresh-trade-status' role='status'>{tradeStatus}</div>}{tradeResults.map(item => <div className='fresh-trade-result' key={item.symbol}>{item.symbol}: {item.contractId ? `Contract ${item.contractId}` : item.error}</div>)}</section> :
                tab === 'Bulk Trade' ? <section className='fresh-tool-panel fresh-trade-panel'><small>CONNECTED DERIV ACCOUNT</small><h2>Bulk Trade</h2><p>Select multiple Synthetic Indices and place one separate contract on each selected market. Trades execute sequentially through your authenticated Deriv connection.</p><div className='fresh-bulk-market-list'>{markets.map(item => <label key={item.symbol}><input type='checkbox' checked={bulkSymbols.includes(item.symbol)} onChange={e => setBulkSymbols(current => e.target.checked ? [...current, item.symbol] : current.filter(symbol => symbol !== item.symbol))}/><span>{item.name}</span><small>{item.symbol}</small></label>)}</div><div className='fresh-trade-fields'><label>CONTRACT TYPE<select value={tradeContract} onChange={e => setTradeContract(e.target.value as TradeContract)}><option value='EVEN'>Even</option><option value='ODD'>Odd</option><option value='OVER'>Over</option><option value='UNDER'>Under</option><option value='MATCHES'>Matches</option><option value='DIFFERS'>Differs</option></select></label><label>STAKE PER MARKET ({client.currency || 'USD'})<input type='number' min='0.35' step='0.01' value={risk.stake} onChange={e => setRisk(v => ({ ...v, stake: e.target.value }))}/></label><label>DURATION (TICKS)<input type='number' min='1' step='1' value={risk.durationTicks} onChange={e => setRisk(v => ({ ...v, durationTicks: e.target.value }))}/></label>{['OVER','UNDER','MATCHES','DIFFERS'].includes(tradeContract) && <label>DIGIT / BARRIER<input type='number' min='0' max='9' step='1' value={tradePrediction} onChange={e => setTradePrediction(e.target.value)}/></label>}</div><div className='fresh-bulk-summary'>{bulkSymbols.length} markets selected · Maximum stake exposure: {(Number(risk.stake) * bulkSymbols.length).toFixed(2)} {client.currency || 'USD'}</div><button className='fresh-trade-action' disabled={tradeBusy || connectionStatus !== CONNECTION_STATUS.OPENED || !bulkSymbols.length} onClick={executeBulkTrades}>{tradeBusy ? 'EXECUTING BULK TRADES…' : `EXECUTE ${bulkSymbols.length} BULK TRADES`}</button>{tradeStatus && <div className='fresh-trade-status' role='status'>{tradeStatus}</div>}{tradeResults.map(item => <div className='fresh-trade-result' key={item.symbol}>{item.symbol}: {item.contractId ? `Contract ${item.contractId}` : item.error}</div>)}</section> :
                tab === 'Charts' ? <section className='fresh-tool-panel fresh-chart-panel'>
                    <small>LIVE DERIV MARKET DATA</small><h2>Charts</h2>
                    <p>Price movement is plotted from the live tick stream received by this workspace. The chart shows the latest 80 available ticks.</p>
                    <label>SELECT MARKET<select value={selected} onChange={e => setSelected(e.target.value)}>{markets.map(x => <option key={x.symbol} value={x.symbol}>{x.name}</option>)}</select></label>
                    <div className='fresh-chart-summary'><span>{markets.find(x => x.symbol === selected)?.name ?? selected}</span><strong>{selectedQuote ? selectedQuote.quote.toFixed(selectedQuote.pipSize) : 'Waiting for tick…'}</strong><small>{chartValues.length} LIVE TICK POINTS</small></div>
                    {chartValues.length > 1 ? <div className='fresh-live-chart'><svg viewBox='0 0 800 240' role='img' aria-label={`Live price chart for ${selected}`} preserveAspectRatio='none'>
                        <line x1='0' y1='20' x2='800' y2='20'/><line x1='0' y1='120' x2='800' y2='120'/><line x1='0' y1='220' x2='800' y2='220'/>
                        <polyline points={chartPoints} fill='none' stroke='#d6ad57' strokeWidth='3' strokeLinejoin='round' strokeLinecap='round'/>
                    </svg><div><span>LOW {chartMin.toFixed(selectedQuote?.pipSize ?? 2)}</span><span>HIGH {chartMax.toFixed(selectedQuote?.pipSize ?? 2)}</span></div></div> : <div className='fresh-empty'>Waiting for at least two live ticks to draw the chart.</div>}
                    <div className='fresh-market-grid'>{quoteList.slice(0, 8).map(q => <button key={q.symbol} onClick={() => setSelected(q.symbol)}><span>{q.name}</span><strong>{q.quote.toFixed(q.pipSize)}</strong><small>OPEN CHART ↗</small></button>)}</div>
                </section> :
                <section className='fresh-tool-panel fresh-tutorials'>
                    <small>QUICK START GUIDES</small><h2>Tutorials</h2><p>Learn the key SIMBAVII TRADER tools before placing a trade.</p>
                    <div className='fresh-tutorial-grid'>
                        <article><b>01 · CONNECT</b><h3>Link your Deriv account</h3><p>Choose Login with Deriv, approve the requested access on Deriv, then return to SIMBAVII TRADER. Confirm the account and balance shown in the workspace.</p></article>
                        <article><b>02 · ANALYSE</b><h3>Read the Analysis Tool</h3><p>Select a Synthetic Index. The tool loads recent tick history, then appends live ticks. Digit percentages describe the sample only; they are not guaranteed predictions.</p></article>
                        <article><b>03 · BUILD</b><h3>Use the native Bot Builder</h3><p>Open Bot Builder to create or import Blockly XML. Check every block, stake, duration and stop condition before pressing the native Run control.</p></article>
                        <article><b>04 · CONTROL RISK</b><h3>Start with Demo trading</h3><p>Set a fixed stake and trade duration. Bulk Trade can open several contracts, so the total exposure increases with every selected market. No strategy guarantees profit.</p></article>
                    </div>
                </section>}
            </section>
            <div
                className={`fresh-native-builder ${tab === 'Bot Builder' ? 'is-active' : 'is-suspended'}`}
                aria-hidden={tab !== 'Bot Builder'}
            >
                <BotBuilder />
            </div>
        </main>
        <RunPanel />
        </>
    );
});
export default FreshTradingWorkspace;
