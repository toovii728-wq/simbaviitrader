import { observer } from 'mobx-react-lite';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '@/hooks/useStore';
import { DERIV_MARKETS, DerivLiveClient, DerivMarket, TickSnapshot } from './deriv-live-client';
import { getVbotStrategy, Strategy } from './strategies';
import './viitrader.scss';

type WorkspaceTab = 'Dashboard' | 'Bot Builder' | 'Free Bots' | 'Analysis Tool' | 'AI Scanner' | 'Manual Trading' | 'Bulk Trade' | 'Charts' | 'Tutorials';
type FreebotSide = 'Higher' | 'Lower';
type LogEntry = {
    id: number;
    time: string;
    level: 'info' | 'success' | 'warning' | 'error';
    message: string;
    data?: unknown;
};
type TradeOrder =
    | { kind: 'digit'; symbol: string; side: 'over' | 'under'; barrier: number; stake: number; duration: number }
    | { kind: 'digit-contract'; symbol: string; contractType: 'DIGITEVEN' | 'DIGITODD' | 'DIGITMATCH' | 'DIGITDIFF'; barrier?: number; stake: number; duration: number }
    | { kind: 'higher-lower'; symbol: string; side: FreebotSide; barrier: number; stake: number; duration: number };
type TradeCycle = {
    kind: 'dig-bot' | 'freebot' | 'manual' | 'bulk';
    pending: Set<number>;
    submitting: boolean;
    failed: boolean;
    strategy?: Strategy;
};

const TABS: WorkspaceTab[] = ['Dashboard', 'Bot Builder', 'Free Bots', 'Analysis Tool', 'AI Scanner', 'Manual Trading', 'Bulk Trade', 'Charts', 'Tutorials'];
const DERIV_APP_ID = process.env.NEXT_PUBLIC_DERIV_APP_ID ?? '';

const parseNumber = (value: string, fallback: number) => {
    const number = Number(value);
    return Number.isFinite(number) ? number : fallback;
};

const formatTime = () => new Date().toLocaleTimeString();

const ViitraderWorkspace = observer(() => {
    const { client } = useStore();
    const loginId = client?.loginid ?? '';
    const isLoggedIn = Boolean(client?.is_logged_in && loginId);
    const sessionToken = isLoggedIn ? client.getToken() : '';
    const [entered, setEntered] = useState(false);
    const [activeTab, setActiveTab] = useState<WorkspaceTab>('Dashboard');
    const [connection, setConnection] = useState<'connecting' | 'connected' | 'disconnected' | 'error'>('disconnected');
    const [connectionMessage, setConnectionMessage] = useState('');
    const [authorized, setAuthorized] = useState(false);
    const [accountCurrency, setAccountCurrency] = useState('');
    const [marketOptions, setMarketOptions] = useState<DerivMarket[]>([...DERIV_MARKETS]);
    const [markets, setMarkets] = useState<Record<string, TickSnapshot>>({});
    const [logs, setLogs] = useState<LogEntry[]>([]);
    const [marketFilter, setMarketFilter] = useState('1HZ75V');
    const [loadedStrategy, setLoadedStrategy] = useState<Strategy | null>(null);
    const [stake, setStake] = useState('2');
    const [takeProfit, setTakeProfit] = useState('10');
    const [stopLoss, setStopLoss] = useState('10');
    const [running, setRunning] = useState(false);
    const [freebotRunning, setFreebotRunning] = useState(false);
    const [tradeBusy, setTradeBusy] = useState(false);
    const [netProfit, setNetProfit] = useState(0);
    const [currentStake, setCurrentStake] = useState(2);
    const [tradeMessage, setTradeMessage] = useState('Log in with Deriv to enable live trade execution.');
    const [watchMessage, setWatchMessage] = useState('Load a Vbot signal to start monitoring its live digit percentages.');
    const [freebotMarket, setFreebotMarket] = useState('1HZ75V');
    const [higherDuration, setHigherDuration] = useState('5');
    const [higherBarrier, setHigherBarrier] = useState('1');
    const [lowerDuration, setLowerDuration] = useState('2');
    const [lowerBarrier, setLowerBarrier] = useState('1');
    const [freebotNextSide, setFreebotNextSide] = useState<FreebotSide>('Higher');
    const [manualContract, setManualContract] = useState<'DIGITOVER' | 'DIGITUNDER' | 'DIGITEVEN' | 'DIGITODD' | 'DIGITMATCH' | 'DIGITDIFF'>('DIGITOVER');
    const [manualBarrier, setManualBarrier] = useState('5');
    const [manualDuration, setManualDuration] = useState('1');
    const [bulkMarkets, setBulkMarkets] = useState<string[]>([]);
    const clientRef = useRef<DerivLiveClient | null>(null);
    const logIdRef = useRef(0);
    const cycleRef = useRef<TradeCycle | null>(null);
    const pendingRecoveryRef = useRef<Strategy | null>(null);
    const netProfitRef = useRef(0);
    const currentStakeRef = useRef(2);
    const stakeRef = useRef(stake);
    const accountCurrencyRef = useRef('');
    const riskSettingsRef = useRef({ takeProfit, stopLoss });
    const excludedMarketsRef = useRef(new Set<string>());
    const previousWatchPercentRef = useRef<Record<string, number[]>>({});
    const lastAuthorizedLoginRef = useRef('');
    const marketStateRef = useRef(markets);
    marketStateRef.current = markets;
    netProfitRef.current = netProfit;
    currentStakeRef.current = currentStake;
    stakeRef.current = stake;
    accountCurrencyRef.current = accountCurrency;
    riskSettingsRef.current = { takeProfit, stopLoss };

    const addLog = useCallback((level: LogEntry['level'], message: string, data?: unknown) => {
        const entry = { id: ++logIdRef.current, time: formatTime(), level, message, data };
        setLogs(current => [entry, ...current].slice(0, 250));
    }, []);

    const finishCycle = useCallback(() => {
        const cycle = cycleRef.current;
        if (!cycle || cycle.submitting || cycle.pending.size > 0) return;
        cycleRef.current = null;
        setTradeBusy(false);
        if (cycle.failed) {
            setTradeMessage('A contract in the last cycle could not be placed. Review the trade log before restarting.');
        }
    }, []);

    const connect = useCallback(async () => {
        if (!clientRef.current) {
            let liveClient: DerivLiveClient;
            liveClient = new DerivLiveClient(DERIV_APP_ID, {
                onStatus: (status, detail) => {
                    if (clientRef.current !== liveClient) return;
                    setConnection(status);
                    setConnectionMessage(detail ?? '');
                },
                onMarkets: liveMarkets => {
                    if (clientRef.current !== liveClient) return;
                    setMarketOptions(liveMarkets);
                },
                onTick: snapshot => {
                    if (clientRef.current !== liveClient) return;
                    setMarkets(current => ({ ...current, [snapshot.symbol]: snapshot }));
                },
                onLog: (level, message, data) => {
                    if (clientRef.current === liveClient) addLog(level, message, data);
                },
                onContractPurchased: contractId => {
                    if (clientRef.current !== liveClient) return;
                    cycleRef.current?.pending.add(contractId);
                    addLog('info', 'A live contract was purchased.', { contractId });
                },
                onContractUpdate: contract => {
                    if (clientRef.current !== liveClient) return;
                    const isFinished = contract.is_sold === 1 || (contract.status && contract.status !== 'open');
                    const cycle = cycleRef.current;
                    const contractId = Number(contract.contract_id);
                    if (!isFinished || !cycle || !cycle.pending.delete(contractId)) return;

                    const profit = Number(contract.profit ?? 0);
                    netProfitRef.current += profit;
                    setNetProfit(netProfitRef.current);
                    if (cycle.kind === 'dig-bot') {
                        currentStakeRef.current =
                            profit < 0 ? currentStakeRef.current * 2 : parseNumber(stakeRef.current, 2);
                        setCurrentStake(currentStakeRef.current);
                        pendingRecoveryRef.current =
                            profit < 0 ? cycle.strategy ?? pendingRecoveryRef.current : null;
                    }
                    addLog(profit >= 0 ? 'success' : 'warning', 'Live contract settled.', {
                        contractId,
                        profit,
                        sessionProfit: netProfitRef.current,
                    });
                    setTradeMessage(
                        `Contract ${contractId} settled with ${profit >= 0 ? 'profit' : 'loss'} ${profit.toFixed(2)} ${accountCurrencyRef.current}.`
                    );

                    const takeProfitLimit = parseNumber(riskSettingsRef.current.takeProfit, 10);
                    const stopLossLimit = Math.abs(parseNumber(riskSettingsRef.current.stopLoss, 10));
                    if (netProfitRef.current >= takeProfitLimit || netProfitRef.current <= -stopLossLimit) {
                        setRunning(false);
                        setFreebotRunning(false);
                        setTradeMessage(
                            netProfitRef.current >= takeProfitLimit
                                ? 'Take-profit limit reached. New live entries have stopped.'
                                : 'Stop-loss limit reached. New live entries have stopped.'
                        );
                        addLog('warning', 'A configured session risk limit was reached. New entries are stopped.');
                    }
                    finishCycle();
                },
            });
            clientRef.current = liveClient;
        }

        try {
            await clientRef.current.connect();
        } catch (error) {
            const message = error instanceof Error ? error.message : 'Unable to connect to Deriv.';
            setConnection('error');
            setConnectionMessage(message);
            addLog('error', message);
            throw error;
        }
    }, [addLog, finishCycle]);

    useEffect(() => {
        document.body.classList.add('viitrader-mode');
        void connect().catch(() => undefined);
        return () => {
            clientRef.current?.disconnect();
            clientRef.current = null;
            document.body.classList.remove('viitrader-mode');
        };
    }, [connect]);

    useEffect(() => {
        let cancelled = false;
        const authorizeAccount = async () => {
            if (!isLoggedIn) {
                setAuthorized(false);
                setAccountCurrency('');
                accountCurrencyRef.current = '';
                setTradeMessage('Log in with Deriv to enable live trade execution.');
                setRunning(false);
                setFreebotRunning(false);
                if (lastAuthorizedLoginRef.current) {
                    clientRef.current?.disconnect();
                    clientRef.current = null;
                    lastAuthorizedLoginRef.current = '';
                    cycleRef.current = null;
                    setTradeBusy(false);
                    void connect().catch(() => undefined);
                }
                return;
            }

            if (!sessionToken) {
                setAuthorized(false);
                setTradeMessage('The active Deriv session has no available authorization. Log in again to trade.');
                addLog('warning', 'The active Deriv account token is not available in the template session.');
                return;
            }

            if (lastAuthorizedLoginRef.current && lastAuthorizedLoginRef.current !== loginId) {
                setRunning(false);
                setFreebotRunning(false);
                setAuthorized(false);
                cycleRef.current = null;
                setTradeBusy(false);
                clientRef.current?.disconnect();
                clientRef.current = null;
            }

            try {
                await connect();
                if (cancelled || !clientRef.current) return;
                const currency = await clientRef.current.authorize(sessionToken);
                if (cancelled) return;
                lastAuthorizedLoginRef.current = loginId;
                accountCurrencyRef.current = currency;
                setAccountCurrency(currency);
                setAuthorized(true);
                setTradeMessage(`Deriv account ${loginId} is connected in ${currency}. Live execution is available.`);
            } catch (error) {
                if (cancelled) return;
                const message = error instanceof Error ? error.message : 'Deriv account authorization failed.';
                setAuthorized(false);
                setTradeMessage(message);
                addLog('error', message);
            }
        };

        void authorizeAccount();
        return () => {
            cancelled = true;
        };
    }, [addLog, connect, isLoggedIn, loginId, sessionToken]);

    const availableMarkets = useMemo(() => new Set<string>(marketOptions.map(market => market.symbol)), [marketOptions]);
    const vbotOpportunities = useMemo(
        () =>
            Object.values(markets)
                .filter(snapshot => snapshot.tickCount >= 100)
                .map(getVbotStrategy)
                .filter((strategy): strategy is Strategy => Boolean(strategy)),
        [markets]
    );

    const placeOrders = useCallback(
        (kind: TradeCycle['kind'], orders: TradeOrder[], strategy?: Strategy) => {
            if (cycleRef.current || !authorized || !clientRef.current) return;
            const cycle: TradeCycle = { kind, pending: new Set(), submitting: true, failed: false, strategy };
            cycleRef.current = cycle;
            setTradeBusy(true);
            const currency = accountCurrencyRef.current;
            const liveClient = clientRef.current;
            const submissions = orders.map(order =>
                (order.kind === 'digit'
                    ? liveClient.buyDigitContract({
                          symbol: order.symbol,
                          contractType: order.side === 'over' ? 'DIGITOVER' : 'DIGITUNDER',
                          barrier: order.barrier,
                          stake: order.stake,
                          currency,
                          duration: order.duration,
                      })
                    : order.kind === 'digit-contract'
                    ? liveClient.buyDigitContract({
                          symbol: order.symbol,
                          contractType: order.contractType,
                          barrier: order.barrier,
                          stake: order.stake,
                          currency,
                          duration: order.duration,
                      })
                    : liveClient.buyHigherLowerContract({
                          symbol: order.symbol,
                          direction: order.side,
                          barrierOffset: order.barrier,
                          stake: order.stake,
                          currency,
                          duration: order.duration,
                      })
                ).catch(error => {
                    cycle.failed = true;
                    const message = error instanceof Error ? error.message : 'The trade request failed.';
                    addLog('error', message, { symbol: order.symbol, side: order.side });
                    return null;
                })
            );
            void Promise.all(submissions).then(() => {
                cycle.submitting = false;
                if (cycle.failed) {
                    setRunning(false);
                    setFreebotRunning(false);
                }
                finishCycle();
            });
        },
        [addLog, authorized, finishCycle]
    );

    useEffect(() => {
        if (!running || !authorized || cycleRef.current) return;
        if (
            netProfit >= parseNumber(takeProfit, 10) ||
            netProfit <= -Math.abs(parseNumber(stopLoss, 10))
        ) {
            setRunning(false);
            return;
        }

        const candidates = Object.values(marketStateRef.current)
            .filter(snapshot => snapshot.tickCount >= 100)
            .filter(snapshot => !excludedMarketsRef.current.has(snapshot.symbol))
            .map(getVbotStrategy)
            .filter((strategy): strategy is Strategy => Boolean(strategy));
        const recovery = pendingRecoveryRef.current;
        const signal = recovery
            ? candidates.find(candidate => candidate.symbol === recovery.symbol)
            : loadedStrategy
            ? candidates.find(candidate => candidate.symbol === loadedStrategy.symbol)
            : candidates[0];
        if (!signal) {
            setTradeMessage('Dig Bot is scanning live Volatility markets for a qualifying setup.');
            return;
        }

        const stakeLimit = Math.max(0, Math.abs(parseNumber(stopLoss, 10)) + netProfit);
        if (currentStake > stakeLimit) {
            setRunning(false);
            setTradeMessage('The next Martingale stake would exceed the configured stop-loss. Dig Bot has stopped.');
            return;
        }
        setTradeMessage(
            `Dig Bot is placing ${signal.side === 'over' ? 'Over 2' : 'Under 7'} on ${signal.symbol}; entry digit ${signal.entryDigit}.`
        );
        placeOrders('dig-bot', [
            {
                kind: 'digit',
                symbol: signal.symbol,
                side: signal.side,
                barrier: recovery?.symbol === signal.symbol ? signal.recoveryBarrier : signal.barrier,
                stake: currentStake,
                duration: 1,
            },
        ], signal);
    }, [
        authorized,
        currentStake,
        loadedStrategy,
        markets,
        netProfit,
        placeOrders,
        running,
        stopLoss,
        takeProfit,
    ]);

    useEffect(() => {
        if (!freebotRunning || !authorized || cycleRef.current) return;
        if (
            netProfit >= parseNumber(takeProfit, 10) ||
            netProfit <= -Math.abs(parseNumber(stopLoss, 10))
        ) {
            setFreebotRunning(false);
            return;
        }
        if (!marketStateRef.current[freebotMarket]?.tickCount) return;

        const firstSide = freebotNextSide;
        const secondSide: FreebotSide = firstSide === 'Higher' ? 'Lower' : 'Higher';
        const orders: TradeOrder[] = [firstSide, secondSide].map(side => ({
            kind: 'higher-lower',
            symbol: freebotMarket,
            side,
            barrier: parseNumber(side === 'Higher' ? higherBarrier : lowerBarrier, 0),
            stake: parseNumber(stake, 0),
            duration: parseNumber(side === 'Higher' ? higherDuration : lowerDuration, 0),
        }));
        setFreebotNextSide(secondSide);
        setTradeMessage(`Freebot is submitting Higher and Lower contracts together on ${freebotMarket}.`);
        addLog('warning', 'Freebot is submitting a simultaneous Higher/Lower pair.', {
            symbol: freebotMarket,
            stake: parseNumber(stake, 0),
            contracts: orders.map(({ side, barrier, duration }) => ({ side, barrier, duration })),
        });
        placeOrders('freebot', orders);
    }, [
        addLog,
        authorized,
        freebotMarket,
        freebotNextSide,
        freebotRunning,
        higherBarrier,
        higherDuration,
        lowerBarrier,
        lowerDuration,
        netProfit,
        placeOrders,
        stake,
        stopLoss,
        takeProfit,
        markets,
    ]);

    useEffect(() => {
        if (!loadedStrategy) return;
        const snapshot = markets[loadedStrategy.symbol];
        if (!snapshot?.tickCount) return;
        const targetDigits = loadedStrategy.side === 'over' ? [0, 1, 2] : [7, 8, 9];
        const currentPercentages = snapshot.percentages;
        const previousPercentages = previousWatchPercentRef.current[loadedStrategy.symbol];
        const risingDigits = previousPercentages
            ? targetDigits.filter(digit => currentPercentages[digit] > previousPercentages[digit])
            : [];
        previousWatchPercentRef.current[loadedStrategy.symbol] = [...currentPercentages];
        const breachedDigits = targetDigits.filter(digit => currentPercentages[digit] >= 9.8);

        if (risingDigits.length || breachedDigits.length) {
            const reason = breachedDigits.length
                ? `digit ${breachedDigits.join(', ')} reached or exceeded 9.8%`
                : `digit ${risingDigits.join(', ')} started rising`;
            setWatchMessage(
                `Exit ${loadedStrategy.symbol}: ${reason}. Dig Bot has excluded this market and is searching other live markets.`
            );
            excludedMarketsRef.current.add(loadedStrategy.symbol);
            if (pendingRecoveryRef.current?.symbol === loadedStrategy.symbol) pendingRecoveryRef.current = null;
            setLoadedStrategy(null);
            setTradeMessage(`Dig Bot stopped new entries on ${loadedStrategy.symbol} and resumed scanning.`);
            addLog('warning', `Dig Bot market watch alert: ${reason}.`, { symbol: loadedStrategy.symbol });
            return;
        }

        const highestPercent = Math.max(...targetDigits.map(digit => currentPercentages[digit]));
        setWatchMessage(
            `${loadedStrategy.symbol} remains below 9.8% with no rising target digit (${highestPercent.toFixed(1)}%). Dig Bot is monitoring live ticks.`
        );
    }, [addLog, loadedStrategy, markets]);

    const loadVbotConfig = (strategy: Strategy) => {
        excludedMarketsRef.current.delete(strategy.symbol);
        pendingRecoveryRef.current = null;
        setLoadedStrategy(strategy);
        setMarketFilter(strategy.symbol);
        previousWatchPercentRef.current[strategy.symbol] = [];
        const config = {
            engine: 'Viitrader Vbot',
            market: strategy.symbol,
            contract: strategy.side === 'over' ? 'Over 2' : 'Under 7',
            recovery: strategy.side === 'over' ? 'Over 3' : 'Under 6',
            entryPoint: strategy.entryDigit,
            thresholdPercent: 9.8,
            martingaleMultiplier: 2,
            takeProfit: parseNumber(takeProfit, 10),
            stopLoss: parseNumber(stopLoss, 10),
        };
        setWatchMessage(`Monitoring ${strategy.symbol} live for rising target percentages or a 9.8% threshold breach.`);
        setTradeMessage('Vbot JSON configuration loaded to Dig Bot. Select Run to start live execution.');
        addLog('success', 'Vbot JSON configuration loaded to Dig Bot.', config);
    };

    const startDigBot = () => {
        if (!loadedStrategy) {
            setTradeMessage('Load a Vbot signal to Dig Bot before selecting Run.');
            return;
        }
        if (freebotRunning) {
            setTradeMessage('Stop Freebot before starting Dig Bot.');
            return;
        }
        if (!authorized) {
            setTradeMessage('Log in with Deriv before starting live Dig Bot execution.');
            return;
        }
        if (parseNumber(stake, 0) <= 0 || parseNumber(takeProfit, 0) <= 0 || parseNumber(stopLoss, 0) <= 0) {
            setTradeMessage('Enter a positive stake, Take Profit, and Stop Loss before running.');
            return;
        }
        setRunning(true);
        setFreebotRunning(false);
        pendingRecoveryRef.current = null;
        setNetProfit(0);
        netProfitRef.current = 0;
        setCurrentStake(parseNumber(stake, 2));
        currentStakeRef.current = parseNumber(stake, 2);
        setTradeMessage('Dig Bot live execution is running with Martingale x2 and configured risk limits.');
        addLog('warning', 'Dig Bot live execution started by the user.');
    };

    const startFreebot = () => {
        const tradeStake = Number(stake);
        const higherTicks = Number(higherDuration);
        const lowerTicks = Number(lowerDuration);
        const higherOffset = Number(higherBarrier);
        const lowerOffset = Number(lowerBarrier);
        if (!authorized) {
            setTradeMessage('Log in with Deriv before starting Freebot.');
            return;
        }
        if (running) {
            setTradeMessage('Stop Dig Bot before starting Freebot.');
            return;
        }
        if (!availableMarkets.has(freebotMarket)) {
            setTradeMessage('Choose a supported Volatility market before starting Freebot.');
            return;
        }
        if (!Number.isFinite(tradeStake) || tradeStake <= 0) {
            setTradeMessage('Enter a stake per trade greater than zero.');
            return;
        }
        if (!Number.isInteger(higherTicks) || higherTicks < 1 || !Number.isInteger(lowerTicks) || lowerTicks < 1) {
            setTradeMessage('Higher and Lower durations must be whole numbers of ticks greater than zero.');
            return;
        }
        if (!Number.isFinite(higherOffset) || higherOffset <= 0 || !Number.isFinite(lowerOffset) || lowerOffset <= 0) {
            setTradeMessage('Higher and Lower barrier offsets must be greater than zero.');
            return;
        }
        if (parseNumber(takeProfit, 0) <= 0 || parseNumber(stopLoss, 0) <= 0) {
            setTradeMessage('Enter positive Take Profit and Stop Loss values before running.');
            return;
        }
        setNetProfit(0);
        netProfitRef.current = 0;
        pendingRecoveryRef.current = null;
        currentStakeRef.current = Number(stake);
        setCurrentStake(Number(stake));
        setFreebotRunning(true);
        setTradeMessage(`Freebot is ready to start with a simultaneous Higher and Lower pair on ${freebotMarket}.`);
        addLog('warning', 'Freebot dual-entry execution started by the user.', {
            symbol: freebotMarket,
            stake: tradeStake,
        });
    };

    const stopFreebot = () => {
        setFreebotRunning(false);
        setTradeMessage('Freebot has stopped. Any open contracts will continue to settlement.');
        addLog('info', 'Freebot stopped by the user. Open contracts will settle normally.');
    };

    const stopDigBot = () => {
        setRunning(false);
        setTradeMessage('Dig Bot has stopped. Any open contract will continue to settlement.');
        addLog('info', 'Dig Bot stopped by the user. The open contract will settle normally.');
    };

    const marketLabel = marketOptions.find(market => market.symbol === marketFilter)?.label ?? marketFilter;
    const selectedMarket = markets[marketFilter];

    const DigitAnalysis = ({ snapshot }: { snapshot?: TickSnapshot }) => {
        const digits = snapshot?.digits ?? [];
        const counts = snapshot?.counts ?? Array(10).fill(0);
        const percentages = snapshot?.percentages ?? Array(10).fill(0);
        return (
            <section className='vt-card vt-digit-analysis'>
                <div className='vt-card__heading'>
                    <div><span className='vt-eyebrow'>LIVE ANALYSIS</span><h2>Digit Distribution</h2></div>
                    <span className='vt-live-label'><i />{snapshot ? 'Live' : 'Waiting for ticks'}</span>
                </div>
                <div className='vt-analysis-meta'><span>{marketLabel}</span><span>{snapshot?.tickCount ?? 0} / 100 ticks</span></div>
                <div className='vt-current-tick'>
                    <div><span className='vt-eyebrow'>CURRENT TICK</span><strong>{snapshot ? snapshot.quote.toFixed(snapshot.pipSize) : '—'}</strong></div>
                    <div className='vt-last-digit'><span>LAST DIGIT</span><strong>{snapshot?.lastDigit ?? '—'}</strong><b>▲</b></div>
                </div>
                <div className='vt-digit-grid'>{Array.from({ length: 10 }, (_, digit) => (
                    <div key={digit} className={`vt-digit-ring ${snapshot?.lastDigit === digit ? 'is-current' : ''}`}>
                        <div className='vt-digit-ring__circle'><strong>{digit}</strong><span>{percentages[digit].toFixed(1)}%</span></div>
                        <small>{counts[digit]} ticks</small>
                    </div>
                ))}</div>
                <div className='vt-recent-digits'>
                    <span>RECENT DIGITS</span>
                    <div>{digits.slice(-20).reverse().map((digit, index) => <b key={`${index}-${digit}`} className={index === 0 ? 'is-latest' : ''}>{digit}</b>)}</div>
                </div>
            </section>
        );
    };

    const RiskControls = () => (
        <div className='vt-risk-grid vt-risk-grid--vbot'>
            <label>Stake per trade<input type='number' min='0.01' step='0.01' value={stake} onChange={event => setStake(event.target.value)} disabled={running || freebotRunning} /></label>
            <label>Take Profit<input type='number' min='0.01' step='0.01' value={takeProfit} onChange={event => setTakeProfit(event.target.value)} disabled={running || freebotRunning} /></label>
            <label>Stop Loss<input type='number' min='0.01' step='0.01' value={stopLoss} onChange={event => setStopLoss(event.target.value)} disabled={running || freebotRunning} /></label>
            <div className='vt-risk-badge'><span>Recovery</span><strong>Martingale x2</strong></div>
        </div>
    );

    const renderAnalysisTool = () => {
        const snapshot = selectedMarket;
        const rankedDigits = (snapshot?.percentages ?? Array(10).fill(0))
            .map((percentage, digit) => ({ digit, percentage, count: snapshot?.counts[digit] ?? 0 }))
            .sort((a, b) => b.percentage - a.percentage);
        return (
            <div className='vt-tools-grid'>
                <section className='vt-card'>
                    <div className='vt-card__heading'><div><span className='vt-eyebrow'>LIVE MARKET ANALYSIS</span><h2>Digit Analysis</h2></div><span className='vt-live-label'><i />{snapshot ? 'Live data' : 'Waiting for ticks'}</span></div>
                    <label className='vt-field'>Market<select value={marketFilter} onChange={event => setMarketFilter(event.target.value)}>{marketOptions.map(market => <option key={market.symbol} value={market.symbol}>{market.label} ({market.symbol})</option>)}</select></label>
                    {snapshot ? <><div className='vt-analysis-summary'><div><span>Latest quote</span><b>{snapshot.quote.toFixed(snapshot.pipSize)}</b></div><div><span>Latest digit</span><b>{snapshot.lastDigit}</b></div><div><span>Ticks sampled</span><b>{snapshot.tickCount}</b></div></div><div className='vt-analysis-bars'>{snapshot.percentages.map((percentage, digit) => <div className='vt-analysis-bar' key={digit}><span>{digit}</span><div><i style={{ width: percentage + '%' }} /></div><b>{percentage.toFixed(1)}%</b></div>)}</div><div className='vt-recent-digits'><span>RECENT DIGITS</span><div>{snapshot.digits.slice(-30).reverse().map((digit, index) => <b key={index} className={index === 0 ? 'is-latest' : ''}>{digit}</b>)}</div></div></> : <p className='vt-helper-text'>Waiting for live market ticks. The analysis will populate automatically when data arrives.</p>}
                </section>
                <section className='vt-card'><span className='vt-eyebrow'>DISTRIBUTION INSIGHTS</span><h2>Digit Frequency Ranking</h2><div className='vt-ranking-list'>{rankedDigits.map((item, index) => <div key={item.digit}><span className='vt-ranking-position'>#{index + 1}</span><b>Digit {item.digit}</b><span>{item.count} ticks</span><strong>{item.percentage.toFixed(1)}%</strong></div>)}</div><p className='vt-disclaimer'>Historical digit frequency is descriptive only. It does not predict the next tick or guarantee a trading outcome.</p></section>
            </div>
        );
    };

    const renderAiScanner = () => {
        const scanned = Object.values(markets).filter(snapshot => snapshot.tickCount > 0).map(snapshot => ({
            snapshot,
            signal: snapshot.tickCount >= 100 ? getVbotStrategy(snapshot) : undefined,
            strongest: snapshot.percentages.indexOf(Math.max(...snapshot.percentages)),
        })).sort((a, b) => Number(Boolean(b.signal)) - Number(Boolean(a.signal)) || b.snapshot.tickCount - a.snapshot.tickCount);
        return (
            <section className='vt-card'>
                <div className='vt-card__heading'><div><span className='vt-eyebrow'>RULE-BASED MARKET SCANNER</span><h2>AI Scanner</h2></div><span className='vt-live-label'><i />Scanning {scanned.length} markets</span></div>
                <p>Scanner reviews live Volatility tick samples, digit distribution and the existing Vbot setup rules. It reports patterns for review; it does not predict prices or guarantee signals.</p>
                <div className='vt-scanner-grid'>{scanned.map(({ snapshot, signal, strongest }) => <article className='vt-scanner-card' key={snapshot.symbol}><div className='vt-strategy-card__top'><span className='vt-symbol-pill'>{snapshot.symbol}</span><span className={signal ? 'vt-signal-pill' : 'vt-neutral-pill'}>{snapshot.tickCount < 100 ? 'Collecting data' : signal ? 'Setup found' : 'No setup'}</span></div><h3>{snapshot.tickCount < 100 ? 'Building sample' : signal ? (signal.side === 'over' ? 'Potential Over 2 setup' : 'Potential Under 7 setup') : 'Monitoring market'}</h3><p>Quote {snapshot.quote.toFixed(snapshot.pipSize)} · {snapshot.tickCount} sampled ticks</p><div className='vt-scanner-meter'><span>Most frequent digit: {strongest}</span><b>{snapshot.percentages[strongest].toFixed(1)}%</b></div>{signal && <small>Rule match: digits {signal.side === 'over' ? '0–2' : '7–9'} are each below 9.8% in this rolling sample.</small>}</article>)}{scanned.length === 0 && <div className='vt-empty-card'>Waiting for live ticks from Deriv.</div>}</div>
                <p className='vt-disclaimer'>This is a transparent rule-based scanner, not a machine-learning prediction service. Synthetic indices can move unpredictably.</p>
            </section>
        );
    };

    const submitManualTrade = () => {
        if (!authorized) { setTradeMessage('Log in with Deriv before placing a manual trade.'); return; }
        const amount = parseNumber(stake, 0);
        const duration = parseNumber(manualDuration, 0);
        const needsBarrier = ['DIGITOVER', 'DIGITUNDER', 'DIGITMATCH', 'DIGITDIFF'].includes(manualContract);
        const barrier = parseNumber(manualBarrier, -1);
        if (amount <= 0 || !Number.isInteger(duration) || duration < 1 || (needsBarrier && (!Number.isInteger(barrier) || barrier < 0 || barrier > 9))) {
            setTradeMessage('Check your stake, duration and digit barrier (0–9).'); return;
        }
        const order: TradeOrder = { kind: 'digit-contract', symbol: marketFilter, contractType: manualContract, barrier: needsBarrier ? barrier : undefined, stake: amount, duration };
        placeOrders('manual', [order]);
        setTradeMessage('Manual trade request submitted. Check the trade log for confirmation.');
    };

    const submitBulkTrades = () => {
        if (!authorized) { setTradeMessage('Log in with Deriv before starting bulk trades.'); return; }
        const amount = parseNumber(stake, 0);
        const duration = parseNumber(manualDuration, 0);
        const needsBarrier = ['DIGITOVER', 'DIGITUNDER', 'DIGITMATCH', 'DIGITDIFF'].includes(manualContract);
        const barrier = parseNumber(manualBarrier, -1);
        const selected = bulkMarkets.filter(symbol => availableMarkets.has(symbol));
        if (!selected.length || amount <= 0 || !Number.isInteger(duration) || duration < 1 || (needsBarrier && (!Number.isInteger(barrier) || barrier < 0 || barrier > 9))) {
            setTradeMessage('Select at least one active market and check your stake, duration and barrier.'); return;
        }
        const orders: TradeOrder[] = selected.map(symbol => ({ kind: 'digit-contract', symbol, contractType: manualContract, barrier: needsBarrier ? barrier : undefined, stake: amount, duration }));
        placeOrders('bulk', orders);
        setTradeMessage('Bulk trade requests submitted. Review each result in the trade log.');
    };

    const renderManualTrading = () => (
        <section className='vt-card'>
            <div className='vt-card__heading'><div><span className='vt-eyebrow'>MANUAL ORDER TICKET</span><h2>Manual Trading</h2></div><span className='vt-live-label'><i />{authorized ? 'Account authorized' : 'Login required'}</span></div>
            <div className='vt-trade-form'>
                <label className='vt-field'>Market<select value={marketFilter} onChange={event => setMarketFilter(event.target.value)}>{marketOptions.map(market => <option key={market.symbol} value={market.symbol}>{market.label} ({market.symbol})</option>)}</select></label>
                <label className='vt-field'>Contract type<select value={manualContract} onChange={event => setManualContract(event.target.value as typeof manualContract)}><option value='DIGITOVER'>Over</option><option value='DIGITUNDER'>Under</option><option value='DIGITEVEN'>Even</option><option value='DIGITODD'>Odd</option><option value='DIGITMATCH'>Matches</option><option value='DIGITDIFF'>Differs</option></select></label>
                {['DIGITOVER', 'DIGITUNDER', 'DIGITMATCH', 'DIGITDIFF'].includes(manualContract) && <label className='vt-field'>Barrier digit (0–9)<input type='number' min='0' max='9' step='1' value={manualBarrier} onChange={event => setManualBarrier(event.target.value)} /></label>}
                <label className='vt-field'>Stake ({accountCurrency || 'account currency'})<input type='number' min='0.35' step='0.01' value={stake} onChange={event => setStake(event.target.value)} /></label>
                <label className='vt-field'>Duration (ticks)<input type='number' min='1' step='1' value={manualDuration} onChange={event => setManualDuration(event.target.value)} /></label>
            </div>
            <div className='vt-action-row'><button className='vt-button vt-button--primary' disabled={!authorized || tradeBusy} onClick={submitManualTrade}>Place Trade</button><span className='vt-helper-text'>A single trade will be placed on the selected market.</span></div>
            <p className='vt-disclaimer'>Live trades use your connected Deriv account and real funds. Check all values before placing an order.</p>
        </section>
    );

    const renderBulkTrade = () => (
        <section className='vt-card'>
            <div className='vt-card__heading'><div><span className='vt-eyebrow'>MULTI-MARKET EXECUTION</span><h2>Bulk Trade</h2></div><span className='vt-live-label'><i />{bulkMarkets.length} selected</span></div>
            <div className='vt-trade-form'>
                <label className='vt-field'>Contract type<select value={manualContract} onChange={event => setManualContract(event.target.value as typeof manualContract)}><option value='DIGITOVER'>Over</option><option value='DIGITUNDER'>Under</option><option value='DIGITEVEN'>Even</option><option value='DIGITODD'>Odd</option><option value='DIGITMATCH'>Matches</option><option value='DIGITDIFF'>Differs</option></select></label>
                {['DIGITOVER', 'DIGITUNDER', 'DIGITMATCH', 'DIGITDIFF'].includes(manualContract) && <label className='vt-field'>Barrier digit (0–9)<input type='number' min='0' max='9' step='1' value={manualBarrier} onChange={event => setManualBarrier(event.target.value)} /></label>}
                <label className='vt-field'>Stake per market<input type='number' min='0.35' step='0.01' value={stake} onChange={event => setStake(event.target.value)} /></label>
                <label className='vt-field'>Duration (ticks)<input type='number' min='1' step='1' value={manualDuration} onChange={event => setManualDuration(event.target.value)} /></label>
            </div>
            <div className='vt-market-select-grid'>{marketOptions.map(market => <label key={market.symbol}><input type='checkbox' checked={bulkMarkets.includes(market.symbol)} onChange={event => setBulkMarkets(current => event.target.checked ? [...current, market.symbol] : current.filter(symbol => symbol !== market.symbol))} /><span><b>{market.label}</b><small>{market.symbol} · {markets[market.symbol]?.tickCount ? 'Live' : 'Waiting for ticks'}</small></span></label>)}</div>
            <div className='vt-action-row'><button className='vt-button vt-button--primary' disabled={!authorized || tradeBusy || !bulkMarkets.length} onClick={submitBulkTrades}>Place {bulkMarkets.length} Trades</button><button className='vt-button vt-button--soft' onClick={() => setBulkMarkets(marketOptions.map(market => market.symbol))}>Select All</button><button className='vt-button vt-button--soft' onClick={() => setBulkMarkets([])}>Clear</button></div>
            <p className='vt-disclaimer'>Each selected market receives a separate live contract. Total stake is stake per market × number of selected markets. Review your exposure before confirming.</p>
        </section>
    );

    const renderCharts = () => (
        <section className='vt-card'><div className='vt-card__heading'><div><span className='vt-eyebrow'>LIVE QUOTES</span><h2>Market Charts</h2></div><span className='vt-live-label'><i />Live tick feed</span></div><div className='vt-market-grid'>{marketOptions.map(market => { const snapshot = markets[market.symbol]; return <button key={market.symbol} className={`vt-market-tile ${marketFilter === market.symbol ? 'is-selected' : ''}`} onClick={() => setMarketFilter(market.symbol)}><span>{market.group}</span><strong>{market.label}</strong><b>{snapshot ? snapshot.quote.toFixed(snapshot.pipSize) : 'Waiting for tick'}</b><small>{snapshot?.tickCount ?? 0} sampled ticks · latest digit {snapshot?.lastDigit ?? '—'}</small></button>; })}</div><p className='vt-helper-text'>Select a market to inspect its live quote and digit history in Analysis Tool.</p></section>
    );

    const renderTutorials = () => (
        <section className='vt-card'><span className='vt-eyebrow'>LEARN THE WORKSPACE</span><h2>Tutorials & Help</h2><div className='vt-tutorial-list'><article><b>1. Connect your Deriv account</b><p>Use the standard Deriv Log in control in the application header. Confirm the account shown before placing trades.</p></article><article><b>2. Read Analysis Tool</b><p>Choose a market and review its rolling digit distribution, latest quote and recent digits.</p></article><article><b>3. Review AI Scanner signals</b><p>Signals are rule-based observations from recent ticks, not predictions or guarantees.</p></article><article><b>4. Manage risk</b><p>Use small stakes, define session limits and remember that losses are possible. Never trade money you cannot afford to lose.</p></article></div></section>
    );

    const renderDashboard = () => (
        <div className='vt-dashboard-grid'>
            <section className='vt-card vt-market-overview'>
                <div className='vt-card__heading'>
                    <div><span className='vt-eyebrow'>MARKET OVERVIEW</span><h2>Live Volatility Markets</h2></div>
                    <span className='vt-live-label'><i />{connection === 'connected' ? 'Streaming' : connection}</span>
                </div>
                <div className='vt-market-grid'>{marketOptions.map(market => {
                    const snapshot = markets[market.symbol];
                    return (
                        <button key={market.symbol} className={`vt-market-tile ${marketFilter === market.symbol ? 'is-selected' : ''}`} onClick={() => setMarketFilter(market.symbol)}>
                            <span>{market.group}</span><strong>{market.label}</strong>
                            <b>{snapshot ? snapshot.quote.toFixed(snapshot.pipSize) : 'Waiting for tick'}</b>
                            <small>{snapshot?.tickCount ?? 0} live ticks · {snapshot ? `Last digit ${snapshot.lastDigit}` : 'Live feed pending'}</small>
                        </button>
                    );
                })}</div>
            </section>
            {DigitAnalysis({ snapshot: selectedMarket })}
            <section className='vt-card vt-quick-status'>
                <span className='vt-eyebrow'>DERIV ACCOUNT</span><h2>{isLoggedIn ? loginId : 'Connect your account'}</h2>
                <p>{authorized ? `Your Deriv account is authorized in ${accountCurrency}.` : 'Use the standard Deriv Log in control in the page header to connect your account.'}</p>
                <div className='vt-status-stats'>
                    <div><span>Connection</span><b className={`vt-state vt-state--${connection}`}>{connection}</b></div>
                    <div><span>Session P/L</span><b className={netProfit >= 0 ? 'vt-positive' : 'vt-negative'}>{netProfit.toFixed(2)} {accountCurrency || 'USD'}</b></div>
                    <div><span>Dig Bot stake</span><b>{currentStake.toFixed(2)} {accountCurrency || 'USD'}</b></div>
                </div>
                <p className='vt-connection-message'>{tradeMessage}</p>
            </section>
        </div>
    );

    const renderDigBot = () => {
        const strategyConfig = loadedStrategy
            ? {
                  engine: 'Viitrader Vbot',
                  market: loadedStrategy.symbol,
                  contract: loadedStrategy.side === 'over' ? 'Over 2' : 'Under 7',
                  recovery: loadedStrategy.side === 'over' ? 'Over 3' : 'Under 6',
                  entryPoint: loadedStrategy.entryDigit,
                  thresholdPercent: 9.8,
                  martingaleMultiplier: 2,
                  takeProfit: parseNumber(takeProfit, 10),
                  stopLoss: parseNumber(stopLoss, 10),
              }
            : null;
        return (
            <section className='vt-card vt-vbot'>
                <div className='vt-card__heading'>
                    <div><span className='vt-eyebrow'>LIVE STRATEGY BOT BUILDER</span><h2>Bot Builder</h2></div>
                    <span className='vt-live-label'><i />{connection === 'connected' ? 'Live scan' : connection}</span>
                </div>
                <p>Vbot is open and scanning all supported standard and 1-second Volatility markets for live digit setups. No XML is used.</p>
                <div className='vt-vbot-rules'>
                    <div><b>Over 2 setup</b><span>Digits 0, 1, and 2 below 9.8% · recovery Over 3</span></div>
                    <div><b>Under 7 setup</b><span>Digits 7, 8, and 9 below 9.8% · recovery Under 6</span></div>
                </div>
                <div className='vt-signal-grid'>
                    {vbotOpportunities.map(strategy => (
                        <article key={strategy.symbol} className='vt-strategy-card'>
                            <div className='vt-strategy-card__top'><span className='vt-symbol-pill'>{strategy.symbol}</span><span className='vt-signal-pill'>Below 9.8%</span></div>
                            <h3>{strategy.side === 'over' ? 'Over 2' : 'Under 7'}</h3>
                            <p>Recovery {strategy.side === 'over' ? 'Over 3' : 'Under 6'} · Entry point {strategy.entryDigit} ({strategy.percentages[strategy.entryDigit].toFixed(1)}%)</p>
                            <button className='vt-button vt-button--primary' onClick={() => loadVbotConfig(strategy)}>Load to Dig Bot</button>
                        </article>
                    ))}
                    {vbotOpportunities.length === 0 && (
                        <div className='vt-empty-card'>Collecting live ticks. Vbot needs 100 ticks per market to calculate the rolling digit percentages.</div>
                    )}
                </div>
                <div className='vt-vbot-config'>
                    <h3>Vbot configuration</h3>
                    {strategyConfig ? (
                        <>
                            <p>{strategyConfig.market} · {strategyConfig.contract} · recovery {strategyConfig.recovery} · entry point {strategyConfig.entryPoint}</p>
                            <details className='vt-json-preview'><summary>View JSON configuration</summary><pre>{JSON.stringify(strategyConfig, null, 2)}</pre></details>
                        </>
                    ) : <p>No configuration loaded. Choose a live signal above.</p>}
                    <RiskControls />
                    <div className='vt-watch-banner'><b>Live market watch</b><span>{watchMessage}</span></div>
                    <div className='vt-action-row'>
                        <button disabled={!loadedStrategy || !authorized || running || freebotRunning || tradeBusy} className='vt-button vt-button--primary' onClick={startDigBot}>Run</button>
                        <button disabled={!running} className='vt-button vt-button--soft' onClick={stopDigBot}>Stop</button>
                        <span className='vt-helper-text'>Status: {running ? 'Running' : 'Stopped'} · Session P/L {netProfit.toFixed(2)} {accountCurrency || 'USD'}</span>
                    </div>
                </div>
                <div className='vt-freebot-log'>
                    <h3>Dig Bot activity</h3>
                    <div className='vt-log-list'>
                        {logs.slice(0, 12).map(log => <div key={log.id} className={`vt-log vt-log--${log.level}`}><time>{log.time}</time><b>{log.level.toUpperCase()}</b><span>{log.message}</span></div>)}
                        {logs.length === 0 && <div className='vt-log-empty'>Vbot signals and trade events will appear here.</div>}
                    </div>
                </div>
            </section>
        );
    };

    const renderFreebot = () => (
        <section className='vt-card vt-freebot'>
            <div className='vt-card__heading'>
                <div><span className='vt-eyebrow'>FREE AUTOMATED BOT</span><h2>Free Bots <span className='vt-freebot-badge'>Higher / Lower (Both)</span></h2></div>
                <span className='vt-live-label'><i />{freebotRunning ? 'Running' : 'Ready'}</span>
            </div>
            <p>Run once at start places one Higher and one Lower trade together. Each cycle waits for both contracts to settle before placing the next pair.</p>
            <div className='vt-freebot-mode'>
                <div><span>Trade type</span><b>Up/Down · Higher/Lower</b></div>
                <div><span>Contract type</span><b>Both</b></div>
                <div><span>Run once at start</span><b>Submit both sides together</b></div>
            </div>
            <div className='vt-freebot-controls'>
                <label className='vt-field'>Market<select value={freebotMarket} onChange={event => setFreebotMarket(event.target.value)} disabled={freebotRunning}><optgroup label='Derived · Continuous Indices'>{marketOptions.map(market => <option key={market.symbol} value={market.symbol}>{market.label} ({market.symbol})</option>)}</optgroup></select></label>
                <label className='vt-field'>Stake per trade<input type='number' min='0.01' step='0.01' value={stake} onChange={event => setStake(event.target.value)} disabled={freebotRunning || running} /></label>
                <label className='vt-field'>Next side<select value={freebotNextSide} onChange={event => setFreebotNextSide(event.target.value as FreebotSide)} disabled={freebotRunning}><option value='Higher'>Higher</option><option value='Lower'>Lower</option></select></label>
                <label className='vt-field'>Take Profit<input type='number' min='0.01' step='0.01' value={takeProfit} onChange={event => setTakeProfit(event.target.value)} disabled={freebotRunning} /></label>
                <label className='vt-field'>Stop Loss<input type='number' min='0.01' step='0.01' value={stopLoss} onChange={event => setStopLoss(event.target.value)} disabled={freebotRunning} /></label>
                <label className='vt-field'>Higher duration (ticks)<input type='number' min='1' step='1' value={higherDuration} onChange={event => setHigherDuration(event.target.value)} disabled={freebotRunning} /></label>
                <label className='vt-field'>Higher barrier below (offset)<input type='number' min='0.01' step='0.01' value={higherBarrier} onChange={event => setHigherBarrier(event.target.value)} disabled={freebotRunning} /></label>
                <label className='vt-field'>Lower duration (ticks)<input type='number' min='1' step='1' value={lowerDuration} onChange={event => setLowerDuration(event.target.value)} disabled={freebotRunning} /></label>
                <label className='vt-field'>Lower barrier above (offset)<input type='number' min='0.01' step='0.01' value={lowerBarrier} onChange={event => setLowerBarrier(event.target.value)} disabled={freebotRunning} /></label>
            </div>
            <div className='vt-freebot-status'>
                <div><span>Execution status</span><b>{freebotRunning ? `Running · next ${freebotNextSide}` : 'Stopped'}</b></div>
                <div><span>Selected market</span><b>{marketOptions.find(market => market.symbol === freebotMarket)?.label ?? freebotMarket}</b></div>
                <div><span>Session P/L</span><b className={netProfit >= 0 ? 'vt-positive' : 'vt-negative'}>{netProfit.toFixed(2)} {accountCurrency || 'USD'}</b></div>
            </div>
            <div className='vt-action-row'>
                <button disabled={!authorized || freebotRunning || running || tradeBusy} className='vt-button vt-button--primary' onClick={startFreebot}>Run</button>
                <button disabled={!freebotRunning} className='vt-button vt-button--soft' onClick={stopFreebot}>Stop</button>
                <span className='vt-helper-text'>{tradeBusy ? 'Waiting for both open contracts to settle.' : tradeMessage}</span>
            </div>
            <div className='vt-freebot-log'>
                <h3>Trade log</h3>
                <div className='vt-log-list'>
                    {logs.slice(0, 12).map(log => <div key={log.id} className={`vt-log vt-log--${log.level}`}><time>{log.time}</time><b>{log.level.toUpperCase()}</b><span>{log.message}</span></div>)}
                    {logs.length === 0 && <div className='vt-log-empty'>Freebot trade events will appear here.</div>}
                </div>
            </div>
            <div className='vt-confirm-banner'>Live contracts use the logged-in Deriv account. Higher and Lower barriers are relative offsets from the current price. Review the stake and risk limits before running.</div>
        </section>
    );

    if (!entered) {
        return (
            <main className='vt-splash'>
                <section className='vt-splash__card'>
                    <div className='vt-brand-mark'>V</div>
                    <span className='vt-eyebrow'>DERIV TRADING WORKSPACE</span>
                    <h1>Welcome to Viitrader</h1>
                    <p>Your live market workspace for analysis and direct Deriv trading.</p>
                    <div className='vt-boot-status'>
                        <span className={`vt-status-dot vt-status-dot--${connection}`} />
                        <div><b>{connection === 'connected' ? 'Live market feed connected' : connection === 'connecting' ? 'Connecting to Deriv' : 'Workspace boot sequence'}</b><small>{connectionMessage || 'Preparing your Viitrader workspace and live market data.'}</small></div>
                    </div>
                    <div className='vt-splash__loader'><span /></div>
                    <button className='vt-button vt-button--primary vt-button--large' onClick={() => setEntered(true)}>Enter workspace</button>
                    <small>{authorized ? `Connected to Deriv account ${loginId}.` : 'Use the standard Deriv Log in control above to enable live trading.'}</small>
                </section>
            </main>
        );
    }

    return (
        <main className='vt-shell'>
            <header className='vt-header'>
                <a className='vt-logo' href='#dashboard' onClick={event => { event.preventDefault(); setActiveTab('Dashboard'); }}>
                    <span className='vt-brand-mark vt-brand-mark--small'>V</span><span><b>VIITRADER</b><small>DERIV WORKSPACE</small></span>
                </a>
                <div className='vt-header__center'>
                    <span className={`vt-connection-pill vt-connection-pill--${connection}`}><i />{connection}</span>
                    <span className={authorized ? 'vt-authorized' : ''}>{authorized ? `Account ${loginId}` : isLoggedIn ? 'Authorizing account' : 'Log in with Deriv'}</span>
                </div>
                <div className='vt-header__actions'><button className='vt-button vt-button--header' onClick={() => void connect().catch(() => undefined)}>Reconnect</button></div>
            </header>
            <nav className='vt-nav' aria-label='Main navigation'>{TABS.map(tab => <button key={tab} onClick={() => setActiveTab(tab)} className={activeTab === tab ? 'is-active' : ''}>{tab}</button>)}</nav>
            <div className='vt-account-bar'><span>{authorized ? `Deriv account ${loginId} · ${accountCurrency}` : 'Account connection uses the standard Deriv login above.'}</span><p>{tradeMessage}</p></div>
            <div className='vt-workspace'>
                <aside className='vt-dock is-open'>
                    <div className='vt-dock-toggle'><span>◉</span><b>Digit Distribution</b></div>
                    <div className='vt-dock-content'>
                        <label className='vt-field'>Market<select value={marketFilter} onChange={event => setMarketFilter(event.target.value)}>{marketOptions.map(market => <option key={market.symbol} value={market.symbol}>{market.label}</option>)}</select></label>
                        {DigitAnalysis({ snapshot: selectedMarket })}
                    </div>
                </aside>
                <div className='vt-main-content'>
                    <div className='vt-page-heading'><div><span className='vt-eyebrow'>LIVE VOLATILITY MARKETS</span><h1>{activeTab}</h1></div><span className='vt-market-count'>{Object.values(markets).filter(market => market.tickCount > 0).length} / {marketOptions.length} markets streaming</span></div>
                    {activeTab === 'Dashboard' && renderDashboard()}
                    {activeTab === 'Bot Builder' && renderDigBot()}
                    {activeTab === 'Free Bots' && renderFreebot()}
                    {activeTab === 'Analysis Tool' && renderAnalysisTool()}
                    {activeTab === 'AI Scanner' && renderAiScanner()}
                    {activeTab === 'Manual Trading' && renderManualTrading()}
                    {activeTab === 'Bulk Trade' && renderBulkTrade()}
                    {activeTab === 'Charts' && renderCharts()}
                    {activeTab === 'Tutorials' && renderTutorials()}
                </div>
            </div>
        </main>
    );
});

export default ViitraderWorkspace;
