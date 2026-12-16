import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DERIV_MARKETS, DerivLiveClient, TickSnapshot } from './deriv-live-client';
import { getVbotStrategy, Strategy, TradeSide } from './strategies';
import './viitrader.scss';

type WorkspaceTab =
    | 'Dashboard'
    | 'Bulk Trade'
    | 'Bot Builder'
    | 'Terminal'
    | 'Manuals Trade'
    | 'AI Scanner';
type FreebotSide = 'Higher' | 'Lower';
type LogEntry = { id: number; time: string; level: string; message: string; data?: unknown };

const TABS: WorkspaceTab[] = [
    'Dashboard',
    'Bot Builder',
];
const DERIV_APP_ID = process.env.NEXT_PUBLIC_DERIV_APP_ID ?? '';

const parseNumber = (value: string, fallback: number) => {
    const number = Number(value);
    return Number.isFinite(number) ? number : fallback;
};

const formatTime = () => new Date().toLocaleTimeString();

const ViitraderWorkspace = () => {
    const [entered, setEntered] = useState(false);
    const [activeTab, setActiveTab] = useState<WorkspaceTab>('Dashboard');
    const [token, setToken] = useState(() => sessionStorage.getItem('viitrader_api_token') || '');
    const [connection, setConnection] = useState<'connecting' | 'connected' | 'disconnected' | 'error'>('disconnected');
    const [connectionMessage, setConnectionMessage] = useState('');
    const [authorized, setAuthorized] = useState(false);
    const [accountCurrency, setAccountCurrency] = useState('');
    const [markets, setMarkets] = useState<Record<string, TickSnapshot>>({});
    const [logs, setLogs] = useState<LogEntry[]>([]);
    const [marketFilter, setMarketFilter] = useState('1HZ75V');
    const [digitPanelOpen, setDigitPanelOpen] = useState(true);
    const [loadedStrategy, setLoadedStrategy] = useState<Strategy | null>(null);
    const [stake, setStake] = useState('1');
    const [takeProfit, setTakeProfit] = useState('10');
    const [stopLoss, setStopLoss] = useState('10');
    const [running, setRunning] = useState(false);
    const [freebotRunning, setFreebotRunning] = useState(false);
    const [tradeBusy, setTradeBusy] = useState(false);
    const [netProfit, setNetProfit] = useState(0);
    const [currentStake, setCurrentStake] = useState(1);
    const [tradeMessage, setTradeMessage] = useState('Connect and authorize a Deriv account to enable live execution.');
    const [manualSide, setManualSide] = useState<TradeSide>('over');
    const [manualBarrier, setManualBarrier] = useState('2');
    const [bulkMarkets, setBulkMarkets] = useState('R_10, R_25');
    const [watchMessage, setWatchMessage] = useState('Load a Vbot signal to start its live percentage watch.');
    const [freebotMarket, setFreebotMarket] = useState('1HZ75V');
    const [higherDuration, setHigherDuration] = useState('1');
    const [higherBarrier, setHigherBarrier] = useState('2');
    const [lowerDuration, setLowerDuration] = useState('1');
    const [lowerBarrier, setLowerBarrier] = useState('7');
    const [freebotNextSide, setFreebotNextSide] = useState<FreebotSide>('Higher');
    const clientRef = useRef<DerivLiveClient | null>(null);
    const logIdRef = useRef(0);
    const tradingRef = useRef(false);
    const netProfitRef = useRef(netProfit);
    const settlementWaiterRef = useRef<((settled: boolean) => void) | null>(null);
    const activeRecoveryRef = useRef<{ symbol: string; barrier: number } | null>(null);
    const pendingRecoveryRef = useRef<{ symbol: string; barrier: number } | null>(null);
    const riskSettingsRef = useRef({ netProfit, stake, takeProfit, stopLoss });
    const excludedMarketsRef = useRef(new Set<string>());
    const previousWatchPercentRef = useRef<number | null>(null);
    const previousQuoteRef = useRef<Record<string, number>>({});
    const marketStateRef = useRef(markets);
    marketStateRef.current = markets;
    netProfitRef.current = netProfit;
    riskSettingsRef.current = { netProfit, stake, takeProfit, stopLoss };
    const addLog = useCallback((level: string, message: string, data?: unknown) => {
        const entry = { id: ++logIdRef.current, time: formatTime(), level, message, data };
        setLogs(current => [entry, ...current].slice(0, 250));
    }, []);

    const connect = useCallback(async () => {
        clientRef.current?.disconnect();
        setAuthorized(false);
        setMarkets({});
        const client = new DerivLiveClient(DERIV_APP_ID, {
            onStatus: (status, detail) => {
                setConnection(status);
                setConnectionMessage(detail ?? '');
            },
            onTick: snapshot => {
                const previousQuote = previousQuoteRef.current[snapshot.symbol];
                previousQuoteRef.current[snapshot.symbol] = snapshot.quote;
                setMarkets(current => {
                    const previous = current[snapshot.symbol];
                    const movedUp = previousQuote !== undefined && snapshot.quote > previousQuote;
                    const movedDown = previousQuote !== undefined && snapshot.quote < previousQuote;
                    const rises = [...(previous?.rises ?? []), ...(movedUp ? [1] : movedDown ? [0] : [])].slice(-100);
                    return { ...current, [snapshot.symbol]: { ...snapshot, rises } };
                });
            },
            onLog: (level, message, data) => addLog(level, message, data),
            onContractUpdate: contract => {
                const isFinished = contract.is_sold === 1 || (contract.status && contract.status !== 'open');
                if (!isFinished || !tradingRef.current) return;
                const profit = Number(contract.profit ?? 0);
                netProfitRef.current += profit;
                setNetProfit(netProfitRef.current);
                setCurrentStake(current => (profit < 0 ? current * 2 : parseNumber(riskSettingsRef.current.stake, 1)));
                if (activeRecoveryRef.current) {
                    if (profit < 0) pendingRecoveryRef.current = activeRecoveryRef.current;
                    else pendingRecoveryRef.current = null;
                }
                setTradeMessage(`Contract ${contract.contract_id ?? ''} settled with ${profit >= 0 ? 'profit' : 'loss'} ${profit.toFixed(2)}.`);
                addLog(profit >= 0 ? 'success' : 'warning', 'Live contract settled.', {
                    contractId: contract.contract_id,
                    profit,
                });
                tradingRef.current = false;
                setTradeBusy(false);
                settlementWaiterRef.current?.(true);
                settlementWaiterRef.current = null;
                const nextTotal = netProfitRef.current;
                if (nextTotal >= parseNumber(riskSettingsRef.current.takeProfit, 10)) {
                    setRunning(false);
                    setFreebotRunning(false);
                    setTradeMessage('Take-profit limit reached. Live execution has stopped.');
                } else if (nextTotal <= -Math.abs(parseNumber(riskSettingsRef.current.stopLoss, 10))) {
                    setRunning(false);
                    setFreebotRunning(false);
                    setTradeMessage('Stop-loss limit reached. Live execution has stopped.');
                }
            },
        });
        clientRef.current = client;
        try {
            await client.connect();
        } catch (error) {
            const message = error instanceof Error ? error.message : 'Unable to connect to Deriv.';
            setConnection('error');
            setConnectionMessage(message);
            addLog('error', message);
        }
    }, [addLog]);

    useEffect(() => {
        void connect();
        return () => clientRef.current?.disconnect();
    }, [connect]);

    useEffect(() => {
        document.body.classList.add('viitrader-mode');
        return () => document.body.classList.remove('viitrader-mode');
    }, []);

    const selectedMarket = markets[marketFilter];
    const availableMarkets = useMemo(() => new Set<string>(DERIV_MARKETS.map(market => market.symbol)), []);
    const vbotOpportunities = useMemo(
        () =>
            Object.values(markets)
                .filter(snapshot => snapshot.tickCount >= 10)
                .map(getVbotStrategy)
                .filter((strategy): strategy is Strategy => Boolean(strategy)),
        [markets]
    );

    const authorize = async () => {
        if (!token.trim()) {
            setTradeMessage('Enter your Deriv API token before authorizing.');
            return;
        }
        try {
            if (connection !== 'connected') await connect();
            if (!clientRef.current) throw new Error('The Deriv connection is not ready.');
            const currency = await clientRef.current.authorize(token.trim());
            sessionStorage.setItem('viitrader_api_token', token.trim());
            setAccountCurrency(currency);
            setAuthorized(true);
            setTradeMessage(`Account authorized in ${currency}. Live execution is available.`);
        } catch (error) {
            const message = error instanceof Error ? error.message : 'Authorization failed.';
            setAuthorized(false);
            setTradeMessage(message);
            addLog('error', message);
        }
    };

    const executeTrade = useCallback(
        async (
            symbol: string,
            side: TradeSide,
            barrier: number,
            amount = currentStake,
            recoveryBarrier?: number,
            duration = 1,
            contractKind: 'digit' | 'higher-lower' = 'digit'
        ) => {
            if (!authorized || !clientRef.current) {
                setTradeMessage('Authorize your Deriv account before placing live trades.');
                return false;
            }
            if (tradingRef.current) {
                setTradeMessage('A contract is already open. Wait for it to settle before placing another.');
                return false;
            }
            const safeStake = Number(amount);
            if (!Number.isFinite(safeStake) || safeStake <= 0) {
                setTradeMessage('Enter a valid stake greater than zero.');
                addLog('error', 'Trade rejected because the stake must be a positive number.');
                return false;
            }
            if (
                !Number.isFinite(barrier) ||
                (contractKind === 'digit' && (!Number.isInteger(barrier) || barrier < 0 || barrier > 9)) ||
                (contractKind === 'higher-lower' && barrier <= 0)
            ) {
                setTradeMessage(
                    contractKind === 'digit'
                        ? 'Enter a whole-number barrier from 0 to 9.'
                        : 'Enter a Higher/Lower barrier offset greater than zero.'
                );
                addLog(
                    'error',
                    contractKind === 'digit'
                        ? 'Trade rejected because the barrier must be a digit from 0 to 9.'
                        : 'Trade rejected because the Higher/Lower barrier offset must be greater than zero.'
                );
                return false;
            }
            if (!Number.isInteger(duration) || duration < 1) {
                setTradeMessage('Contract duration must be a whole number of ticks greater than zero.');
                addLog('error', 'Trade rejected because the duration must be a positive whole number of ticks.');
                return false;
            }
            tradingRef.current = true;
            setTradeBusy(true);
            activeRecoveryRef.current =
                typeof recoveryBarrier === 'number' ? { symbol, barrier: recoveryBarrier } : null;
            const settled = new Promise<boolean>(resolve => {
                settlementWaiterRef.current = resolve;
            });
            setTradeMessage(`Requesting a live ${side.toUpperCase()} ${barrier} contract on ${symbol}...`);
            try {
                if (contractKind === 'higher-lower') {
                    await clientRef.current.buyHigherLowerContract({
                        symbol,
                        direction: side === 'over' ? 'Higher' : 'Lower',
                        barrierOffset: barrier,
                        stake: safeStake,
                        currency: accountCurrency,
                        duration,
                    });
                } else {
                    await clientRef.current.buyDigitContract({
                        symbol,
                        contractType: side === 'over' ? 'DIGITOVER' : 'DIGITUNDER',
                        barrier,
                        stake: safeStake,
                        currency: accountCurrency,
                        duration,
                    });
                }
                return await settled;
            } catch (error) {
                const message = error instanceof Error ? error.message : 'The trade request failed.';
                setTradeMessage(message);
                addLog('error', message);
                tradingRef.current = false;
                setTradeBusy(false);
                activeRecoveryRef.current = null;
                settlementWaiterRef.current?.(false);
                settlementWaiterRef.current = null;
                return false;
            }
        },
        [accountCurrency, addLog, authorized, currentStake]
    );

    useEffect(() => {
        if (!running || !authorized || tradingRef.current) return;
        if (netProfit >= parseNumber(takeProfit, 10) || netProfit <= -Math.abs(parseNumber(stopLoss, 10))) {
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
            if (recovery && !candidates.some(candidate => candidate.symbol === recovery.symbol)) {
                pendingRecoveryRef.current = null;
            }
            setTradeMessage('Vbot is scanning live markets for a qualifying setup.');
            return;
        }
        const stakeLimit = Math.abs(parseNumber(stopLoss, 10)) + Math.max(netProfit, 0);
        if (currentStake > stakeLimit) {
            setRunning(false);
            setTradeMessage('The next Martingale stake would exceed the configured stop-loss. Execution stopped.');
            return;
        }
        void executeTrade(signal.symbol, signal.side, recovery?.barrier ?? signal.barrier, currentStake, signal.recoveryBarrier);
    }, [currentStake, executeTrade, loadedStrategy, netProfit, running, stopLoss, takeProfit, markets]);

    useEffect(() => {
        if (!freebotRunning || !authorized || tradingRef.current) return;
        if (netProfit >= parseNumber(takeProfit, 10) || netProfit <= -Math.abs(parseNumber(stopLoss, 10))) {
            setFreebotRunning(false);
            return;
        }

        const snapshot = marketStateRef.current[freebotMarket];
        if (!snapshot?.tickCount) return;

        const side = freebotNextSide;
        const duration = parseNumber(side === 'Higher' ? higherDuration : lowerDuration, 0);
        const barrier = parseNumber(side === 'Higher' ? higherBarrier : lowerBarrier, -1);
        const nextSide: FreebotSide = side === 'Higher' ? 'Lower' : 'Higher';
        addLog('warning', `Freebot submitted ${side} on ${freebotMarket}.`, {
            side,
            duration,
            barrier,
            stake: parseNumber(stake, 0),
        });
        setFreebotNextSide(nextSide);
        void executeTrade(
            freebotMarket,
            side === 'Higher' ? 'over' : 'under',
            barrier,
            parseNumber(stake, 0),
            undefined,
            duration,
            'higher-lower'
        ).then(settled => {
            if (!settled) {
                setFreebotNextSide(side);
                setFreebotRunning(false);
            }
        });
    }, [
        addLog,
        authorized,
        executeTrade,
        freebotMarket,
        freebotNextSide,
        freebotRunning,
        higherBarrier,
        higherDuration,
        lowerBarrier,
        lowerDuration,
        netProfit,
        stake,
        stopLoss,
        takeProfit,
    ]);

    useEffect(() => {
        if (!loadedStrategy) return;
        const snapshot = markets[loadedStrategy.symbol];
        if (!snapshot?.tickCount) return;
        const digits = loadedStrategy.side === 'over' ? [0, 1, 2] : [7, 8, 9];
        const highestTargetPercent = Math.max(...digits.map(digit => snapshot.percentages[digit] ?? 0));
        const isRising = previousWatchPercentRef.current !== null && highestTargetPercent > previousWatchPercentRef.current;
        previousWatchPercentRef.current = highestTargetPercent;
        if (highestTargetPercent >= 9.8 || isRising) {
            setWatchMessage(
                `Exit ${loadedStrategy.symbol}: a target digit percentage is rising (${highestTargetPercent.toFixed(1)}%). Vbot is excluding this market and searching others.`
            );
            excludedMarketsRef.current.add(loadedStrategy.symbol);
            if (pendingRecoveryRef.current?.symbol === loadedStrategy.symbol) pendingRecoveryRef.current = null;
            setLoadedStrategy(null);
            setTradeMessage(`Vbot paused entries on ${loadedStrategy.symbol} and resumed scanning other markets.`);
        } else {
            setWatchMessage(
                `${loadedStrategy.symbol} remains below the 9.8% watch threshold (${highestTargetPercent.toFixed(1)}%). Watching live ticks.`
            );
        }
    }, [loadedStrategy, markets]);

    const selectTab = (tab: WorkspaceTab) => {
        setActiveTab(tab);
    };

    const loadVbotConfig = (strategy: Strategy) => {
        excludedMarketsRef.current.delete(strategy.symbol);
        pendingRecoveryRef.current = null;
        setLoadedStrategy(strategy);
        setMarketFilter(strategy.symbol);
        previousWatchPercentRef.current = null;
        setWatchMessage(`Monitoring ${strategy.symbol} as soon as its live tick stream updates.`);
        setTradeMessage('Vbot JSON configuration loaded. Authorize your account before selecting Run.');
        addLog('success', 'Vbot configuration loaded into Bot Builder.', strategy);
    };

    const downloadVbotJson = (strategy: Strategy) => {
        const config = {
            engine: 'Viitrader Vbot',
            market: strategy.symbol,
            contract: strategy.side === 'over' ? `DIGITOVER ${strategy.barrier}` : `DIGITUNDER ${strategy.barrier}`,
            recoveryContract:
                strategy.side === 'over' ? `DIGITOVER ${strategy.recoveryBarrier}` : `DIGITUNDER ${strategy.recoveryBarrier}`,
            entryDigit: strategy.entryDigit,
            thresholdPercent: 9.8,
            martingaleMultiplier: 2,
            takeProfit: parseNumber(takeProfit, 10),
            stopLoss: parseNumber(stopLoss, 10),
        };
        const url = URL.createObjectURL(new Blob([JSON.stringify(config, null, 2)], { type: 'application/json' }));
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = `viitrader-vbot-${strategy.symbol.toLowerCase()}.json`;
        anchor.click();
        URL.revokeObjectURL(url);
    };

    const startVbot = () => {
        if (!loadedStrategy) {
            setTradeMessage('Load a Vbot signal before starting execution.');
            return;
        }
        if (!authorized) {
            setTradeMessage('Authorize your Deriv account before starting live Vbot execution.');
            return;
        }
        if (parseNumber(takeProfit, 0) <= 0 || parseNumber(stopLoss, 0) <= 0) {
            setTradeMessage('Set positive Take Profit and Stop Loss values before running.');
            return;
        }
        setRunning(true);
        setTradeMessage('Vbot live execution is running with Martingale x2 and configured risk limits.');
        addLog('warning', 'Vbot live execution started by the user. Trades will use the authorized Deriv account.');
    };

    const startFreebot = () => {
        const selectedDuration =
            freebotNextSide === 'Higher' ? Number(higherDuration) : Number(lowerDuration);
        const higherOffset = Number(higherBarrier);
        const lowerOffset = Number(lowerBarrier);
        const tradeStake = Number(stake);
        if (!authorized) {
            setTradeMessage('Authorize your Deriv API token before starting Freebot.');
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
        if (
            !Number.isInteger(selectedDuration) ||
            selectedDuration < 1 ||
            !Number.isInteger(Number(higherDuration)) ||
            Number(higherDuration) < 1 ||
            !Number.isInteger(Number(lowerDuration)) ||
            Number(lowerDuration) < 1
        ) {
            setTradeMessage('Higher and Lower durations must be whole numbers of ticks greater than zero.');
            return;
        }
        if (
            !Number.isFinite(higherOffset) ||
            higherOffset <= 0 ||
            !Number.isFinite(lowerOffset) ||
            lowerOffset <= 0
        ) {
            setTradeMessage('Higher and Lower barrier offsets must be greater than zero.');
            return;
        }
        if (parseNumber(takeProfit, 0) <= 0 || parseNumber(stopLoss, 0) <= 0) {
            setTradeMessage('Set positive Take Profit and Stop Loss values before running.');
            return;
        }
        setFreebotRunning(true);
        setTradeMessage(`Freebot is running on ${freebotMarket}; next entry is ${freebotNextSide}.`);
        addLog('warning', 'Freebot Higher/Lower (Both) execution started by the user.', {
            symbol: freebotMarket,
            nextSide: freebotNextSide,
            stake: tradeStake,
        });
    };

    const stopFreebot = () => {
        setFreebotRunning(false);
        setTradeMessage('Freebot has been stopped. Any open contract will continue to settlement.');
        addLog('info', 'Freebot execution stopped by the user.');
    };

    const marketLabel = DERIV_MARKETS.find(market => market.symbol === marketFilter)?.label ?? marketFilter;

    const DigitAnalysis = ({ snapshot }: { snapshot?: TickSnapshot }) => {
        const digits = snapshot?.digits ?? [];
        const counts = snapshot?.counts ?? Array(10).fill(0);
        const percentages = snapshot?.percentages ?? Array(10).fill(0);
        const even = digits.filter(digit => digit % 2 === 0).length;
        const odd = digits.length - even;
        const rise = snapshot?.rises?.filter(value => value === 1).length ?? 0;
        const fall = snapshot?.rises?.filter(value => value === 0).length ?? 0;
        const over = digits.filter(digit => digit >= 5).length;
        const under = digits.length - over;
        const Metric = ({ label, left, right, color }: { label: string; left: number; right: number; color: string }) => {
            const total = left + right;
            const leftPercent = total ? (left / total) * 100 : 50;
            return (
                <div className='vt-metric'>
                    <div className='vt-metric__title'><span>{label}</span><span>{leftPercent.toFixed(0)}% / {(100 - leftPercent).toFixed(0)}%</span></div>
                    <div className='vt-metric__bar'><span style={{ width: `${leftPercent}%`, background: color }} /></div>
                    <div className='vt-metric__labels'><span>{label === 'Even / Odd' ? 'Even' : label === 'Rise / Fall' ? 'Rise' : 'Under 5'}</span><span>{label === 'Even / Odd' ? 'Odd' : label === 'Rise / Fall' ? 'Fall' : 'Over 4'}</span></div>
                </div>
            );
        };
        return (
            <section className='vt-card vt-digit-analysis'>
                <div className='vt-card__heading'><div><span className='vt-eyebrow'>LIVE ANALYSIS</span><h2>Digit Distribution</h2></div><span className='vt-live-label'><i /> {snapshot ? 'Live' : 'Waiting for ticks'}</span></div>
                <div className='vt-analysis-meta'><span>{marketLabel}</span><span>{snapshot?.tickCount ?? 0} / 100 ticks</span></div>
                <div className='vt-current-tick'><div><span className='vt-eyebrow'>CURRENT TICK</span><strong>{snapshot ? snapshot.quote.toFixed(snapshot.pipSize) : '—'}</strong></div><div className='vt-last-digit'><span>LAST DIGIT</span><strong>{snapshot?.lastDigit ?? '—'}</strong><b>▲</b></div></div>
                <div className='vt-digit-grid'>{Array.from({ length: 10 }, (_, digit) => (
                    <div key={digit} className={`vt-digit-ring ${snapshot?.lastDigit === digit ? 'is-current' : ''}`}>
                        <div className='vt-digit-ring__circle'><strong>{digit}</strong><span>{percentages[digit].toFixed(1)}%</span></div>
                        <small>{counts[digit]} ticks</small>
                    </div>
                ))}</div>
                <div className='vt-recent-digits'><span>RECENT DIGITS</span><div>{digits.slice(-20).reverse().map((digit, index) => <b key={`${index}-${digit}`} className={index === 0 ? 'is-latest' : ''}>{digit}</b>)}</div></div>
                <div className='vt-metrics'>
                    {Metric({ label: 'Even / Odd', left: even, right: odd, color: '#16a36a' })}
                    {Metric({ label: 'Rise / Fall', left: rise, right: fall, color: '#16a36a' })}
                    {Metric({ label: 'Over / Under', left: under, right: over, color: '#d86247' })}
                </div>
            </section>
        );
    };

    const RiskControls = () => (
        <div className='vt-risk-grid'>
            <label>Stake<input type='number' min='0.35' step='0.01' value={stake} onChange={event => { setStake(event.target.value); setCurrentStake(parseNumber(event.target.value, 1)); }} /></label>
            <label>Take Profit<input type='number' min='0.01' step='0.01' value={takeProfit} onChange={event => setTakeProfit(event.target.value)} /></label>
            <label>Stop Loss<input type='number' min='0.01' step='0.01' value={stopLoss} onChange={event => setStopLoss(event.target.value)} /></label>
            <div className='vt-risk-badge'><span>Recovery</span><strong>Martingale x2</strong></div>
        </div>
    );

    const renderFreebot = () => (
        <section className='vt-card vt-freebot'>
            <div className='vt-card__heading'>
                <div><span className='vt-eyebrow'>DIRECT DERIV EXECUTION · NO XML</span><h2>Freebot <span className='vt-freebot-badge'>Higher / Lower (Both)</span></h2></div>
                <span className='vt-live-label'><i />{freebotRunning ? 'Running' : 'Ready'}</span>
            </div>
            <p>Freebot alternates Higher and Lower contracts on the selected market. Each order is submitted directly through the authorized Deriv WebSocket connection after the prior contract settles.</p>
            <div className='vt-freebot-controls'>
                <label className='vt-field'>Market
                    <select value={freebotMarket} onChange={event => setFreebotMarket(event.target.value)} disabled={freebotRunning}>
                        {DERIV_MARKETS.map(market => <option key={market.symbol} value={market.symbol}>{market.label} ({market.symbol})</option>)}
                    </select>
                </label>
                <label className='vt-field'>Stake per trade
                    <input type='number' min='0.01' step='0.01' value={stake} onChange={event => setStake(event.target.value)} disabled={freebotRunning} />
                </label>
                <label className='vt-field'>Next side
                    <select value={freebotNextSide} onChange={event => setFreebotNextSide(event.target.value as FreebotSide)} disabled={freebotRunning}>
                        <option value='Higher'>Higher</option>
                        <option value='Lower'>Lower</option>
                    </select>
                </label>
                <label className='vt-field'>Take Profit
                    <input type='number' min='0.01' step='0.01' value={takeProfit} onChange={event => setTakeProfit(event.target.value)} disabled={freebotRunning} />
                </label>
                <label className='vt-field'>Stop Loss
                    <input type='number' min='0.01' step='0.01' value={stopLoss} onChange={event => setStopLoss(event.target.value)} disabled={freebotRunning} />
                </label>
                <label className='vt-field'>Higher duration (ticks)
                    <input type='number' min='1' step='1' value={higherDuration} onChange={event => setHigherDuration(event.target.value)} disabled={freebotRunning} />
                </label>
                <label className='vt-field'>Higher barrier below (offset)
                    <input type='number' min='0.01' step='0.01' value={higherBarrier} onChange={event => setHigherBarrier(event.target.value)} disabled={freebotRunning} />
                </label>
                <label className='vt-field'>Lower duration (ticks)
                    <input type='number' min='1' step='1' value={lowerDuration} onChange={event => setLowerDuration(event.target.value)} disabled={freebotRunning} />
                </label>
                <label className='vt-field'>Lower barrier above (offset)
                    <input type='number' min='0.01' step='0.01' value={lowerBarrier} onChange={event => setLowerBarrier(event.target.value)} disabled={freebotRunning} />
                </label>
            </div>
            <div className='vt-freebot-status'>
                <div><span>Execution status</span><b>{freebotRunning ? `Running · next ${freebotNextSide}` : 'Stopped'}</b></div>
                <div><span>Selected market</span><b>{DERIV_MARKETS.find(market => market.symbol === freebotMarket)?.label ?? freebotMarket}</b></div>
                <div><span>Session P/L</span><b className={netProfit >= 0 ? 'vt-positive' : 'vt-negative'}>{netProfit.toFixed(2)} {accountCurrency || 'USD'}</b></div>
            </div>
            <div className='vt-action-row'>
                <button disabled={!authorized || freebotRunning || tradeBusy} className='vt-button vt-button--primary' onClick={startFreebot}>Run Freebot</button>
                <button disabled={!freebotRunning} className='vt-button vt-button--soft' onClick={stopFreebot}>Stop</button>
                <span className='vt-helper-text'>{tradeBusy ? 'A contract is open; waiting for settlement.' : tradeMessage}</span>
            </div>
            <div className='vt-freebot-log'>
                <h3>Trade log</h3>
                <div className='vt-log-list'>
                    {logs.slice(0, 8).map(log => <div key={log.id} className={`vt-log vt-log--${log.level}`}><time>{log.time}</time><b>{log.level.toUpperCase()}</b><span>{log.message}</span></div>)}
                    {logs.length === 0 && <div className='vt-log-empty'>Freebot trade events will appear here.</div>}
                </div>
            </div>
            <div className='vt-confirm-banner'>Live contracts use your authorized Deriv account. Higher/Lower barriers are relative offsets from the current price. Review stake and loss limits before running.</div>
        </section>
    );

    const renderContent = () => {
        switch (activeTab) {
            case 'Dashboard':
                return (
                    <div className='vt-dashboard-grid'>
                        <section className='vt-card vt-market-overview'>
                            <div className='vt-card__heading'><div><span className='vt-eyebrow'>MARKET OVERVIEW</span><h2>Live Volatility Markets</h2></div><span className='vt-live-label'><i /> {connection === 'connected' ? 'Streaming' : 'Connecting'}</span></div>
                            <div className='vt-market-grid'>{DERIV_MARKETS.map(market => {
                                const snapshot = markets[market.symbol];
                                return <button key={market.symbol} className={`vt-market-tile ${marketFilter === market.symbol ? 'is-selected' : ''}`} onClick={() => setMarketFilter(market.symbol)}>
                                    <span>{market.group}</span><strong>{market.label}</strong><b>{snapshot ? snapshot.quote.toFixed(snapshot.pipSize) : 'Waiting for tick'}</b><small>{snapshot?.tickCount ?? 0} ticks · {snapshot ? `${snapshot.lastDigit} last digit` : 'Live feed pending'}</small>
                                </button>;
                            })}</div>
                        </section>
                        {DigitAnalysis({ snapshot: selectedMarket })}
                        <section className='vt-card vt-quick-status'>
                            <span className='vt-eyebrow'>ACCOUNT & EXECUTION</span><h2>Ready to trade?</h2>
                            <p>{authorized ? 'Your Deriv account is authorized for live orders.' : 'Connect an API token to enable live manual and automated orders.'}</p>
                            <div className='vt-status-stats'><div><span>Connection</span><b className={`vt-state vt-state--${connection}`}>{connection}</b></div><div><span>Session P/L</span><b className={netProfit >= 0 ? 'vt-positive' : 'vt-negative'}>{netProfit.toFixed(2)} USD</b></div><div><span>Current stake</span><b>{currentStake.toFixed(2)} USD</b></div></div>
                            <button className='vt-button vt-button--primary' onClick={() => selectTab('Manuals Trade')}>Open Manual Trade</button>
                            <div className='vt-action-row'>
                                <button className='vt-button vt-button--soft' onClick={() => selectTab('Bulk Trade')}>Bulk Trade</button>
                                <button className='vt-button vt-button--soft' onClick={() => selectTab('AI Scanner')}>AI Scanner</button>
                                <button className='vt-button vt-button--soft' onClick={() => selectTab('Terminal')}>Terminal</button>
                            </div>
                        </section>
                    </div>
                );
            case 'Bulk Trade':
                return <section className='vt-card vt-work-card'><span className='vt-eyebrow'>LIVE ORDER ENTRY</span><h2>Bulk Trade</h2><p>Submit one live digit contract per listed market. Each order uses your current stake and authorized Deriv account.</p><label className='vt-field'>Markets, separated by commas<input value={bulkMarkets} onChange={event => setBulkMarkets(event.target.value)} placeholder='R_10, R_25' /></label><div className='vt-inline-fields'><label className='vt-field'>Contract side<select value={manualSide} onChange={event => setManualSide(event.target.value as TradeSide)}><option value='over'>Digit Over</option><option value='under'>Digit Under</option></select></label><label className='vt-field'>Barrier<input type='number' min='0' max='9' value={manualBarrier} onChange={event => setManualBarrier(event.target.value)} /></label></div>{RiskControls()}<button disabled={!authorized || tradeBusy} className='vt-button vt-button--primary' onClick={async () => { const symbols = [...new Set(bulkMarkets.split(',').map(value => value.trim().toUpperCase()).filter(symbol => availableMarkets.has(symbol)))]; if (!symbols.length) { setTradeMessage('Enter one or more supported Volatility market symbols.'); return; } for (const symbol of symbols) { const result = await executeTrade(symbol, manualSide, parseNumber(manualBarrier, 2)); if (!result) break; } }}>Place Bulk Orders</button><p className='vt-helper-text'>Only verified Volatility symbols are accepted. Orders are submitted sequentially; one unsettled contract blocks the next.</p></section>;
            case 'Bot Builder':
                return (
                    <>
                        <section className='vt-card vt-vbot'>
                            <div className='vt-card__heading'>
                                <div><span className='vt-eyebrow'>DIRECT EXECUTION ENGINE</span><h2>Bot Builder <span className='vt-ai-badge'>Vbot AI</span></h2></div>
                                <span className='vt-live-label'><i />Live scan</span>
                            </div>
                            <p>Vbot scans standard and 1-second Volatility markets for digit groups below 9.8%. Loading a signal configures the strategy; trades require your explicit Run action.</p>
                            <div className='vt-signal-grid'>
                                {vbotOpportunities.map(strategy => (
                                    <article key={strategy.symbol} className='vt-strategy-card'>
                                        <div className='vt-strategy-card__top'><span className='vt-symbol-pill'>{strategy.symbol}</span><span className='vt-signal-pill'>Under 9.8%</span></div>
                                        <h3>{strategy.side === 'over' ? `Over ${strategy.barrier}` : `Under ${strategy.barrier}`}</h3>
                                        <p>Recovery {strategy.side === 'over' ? 'Over' : 'Under'} {strategy.recoveryBarrier} · Minimum-frequency entry {strategy.entryDigit}</p>
                                        <div className='vt-action-row'>
                                            <button className='vt-button vt-button--soft' onClick={() => downloadVbotJson(strategy)}>Export JSON</button>
                                            <button className='vt-button vt-button--primary' onClick={() => loadVbotConfig(strategy)}>Load strategy</button>
                                        </div>
                                    </article>
                                ))}
                                {vbotOpportunities.length === 0 && <div className='vt-empty-card'>Collecting live ticks. Vbot evaluates setups after at least 10 ticks; scanning continues as market data arrives.</div>}
                            </div>
                            <div className='vt-vbot-config'>
                                <h3>Loaded Vbot configuration</h3>
                                {loadedStrategy ? (
                                    <p>{loadedStrategy.symbol} · {loadedStrategy.side.toUpperCase()} {loadedStrategy.barrier} · recovery {loadedStrategy.side.toUpperCase()} {loadedStrategy.recoveryBarrier} · entry {loadedStrategy.entryDigit}</p>
                                ) : <p>No configuration loaded. Choose a signal above to configure Vbot.</p>}
                                {RiskControls()}
                                <div className='vt-watch-banner'><b>Post-load percentage watch</b><span>{watchMessage}</span></div>
                                <div className='vt-action-row'>
                                    <button disabled={!loadedStrategy || !authorized || running || tradeBusy} className='vt-button vt-button--primary' onClick={startVbot}>Run</button>
                                    <button disabled={!running} className='vt-button vt-button--soft' onClick={() => { setRunning(false); setTradeMessage('Vbot has been stopped.'); }}>Stop</button>
                                    <span className='vt-helper-text'>Martingale x2 · Session P/L {netProfit.toFixed(2)} USD</span>
                                </div>
                            </div>
                        </section>
                        {renderFreebot()}
                    </>
                );
            case 'Terminal':
                return <section className='vt-card vt-terminal'><div className='vt-card__heading'><div><span className='vt-eyebrow'>DERIV WEBSOCKET</span><h2>Terminal</h2></div><span className='vt-terminal-status'><i />{connection}</span></div><p>Live API activity, market ticks, account authorization, and contract execution events.</p><div className='vt-log-list'>{logs.map(log => <div key={log.id} className={`vt-log vt-log--${log.level}`}><time>{log.time}</time><b>{log.level.toUpperCase()}</b><span>{log.message}</span>{log.data !== undefined && <pre>{JSON.stringify(log.data, null, 2)}</pre>}</div>)}{logs.length === 0 && <div className='vt-log-empty'>Waiting for Deriv API events…</div>}</div><button className='vt-button vt-button--soft' onClick={() => setLogs([])}>Clear terminal</button></section>;
            case 'Manuals Trade':
                return <section className='vt-card vt-work-card'><span className='vt-eyebrow'>USER-CONTROLLED ORDER</span><h2>Manuals Trade</h2><p>Place a single one-tick Deriv digit contract. Confirm your symbol, side, barrier, and stake before submitting.</p><label className='vt-field'>Market<select value={marketFilter} onChange={event => setMarketFilter(event.target.value)}>{DERIV_MARKETS.map(market => <option key={market.symbol} value={market.symbol}>{market.label} ({market.symbol})</option>)}</select></label><div className='vt-inline-fields'><label className='vt-field'>Direction<select value={manualSide} onChange={event => setManualSide(event.target.value as TradeSide)}><option value='over'>Digit Over</option><option value='under'>Digit Under</option></select></label><label className='vt-field'>Barrier digit<input type='number' min='0' max='9' value={manualBarrier} onChange={event => setManualBarrier(event.target.value)} /></label></div>{RiskControls()}<div className='vt-confirm-banner'>Real-money orders are sent to Deriv using your authorized token. Check your account and risk limits before proceeding.</div><button disabled={!authorized || tradeBusy} className='vt-button vt-button--primary' onClick={() => void executeTrade(marketFilter, manualSide, parseNumber(manualBarrier, 2), parseNumber(stake, 1))}>{tradeBusy ? 'Contract in progress…' : `Buy ${manualSide === 'over' ? 'Over' : 'Under'} ${manualBarrier}`}</button></section>;
            case 'AI Scanner':
                return <section className='vt-card vt-scanner'><div className='vt-card__heading'><div><span className='vt-eyebrow'>LIVE MARKET COMPARISON</span><h2>AI Scanner <span className='vt-ai-badge'>AI</span></h2></div><span className='vt-live-label'><i />Deriv live data</span></div><p>Market rankings use observed tick frequencies only. These statistics are not a prediction or a guarantee of future outcomes.</p><div className='vt-market-grid'>{Object.values(markets).filter(snapshot => snapshot.tickCount > 0).sort((a, b) => Math.min(...a.percentages) - Math.min(...b.percentages)).map(snapshot => { const matchDigit = snapshot.percentages.indexOf(Math.min(...snapshot.percentages)); return <article key={snapshot.symbol} className='vt-market-tile vt-scanner-tile'><span>{DERIV_MARKETS.find(market => market.symbol === snapshot.symbol)?.group}</span><strong>{snapshot.symbol}</strong><b>{snapshot.tickCount} live ticks</b><small>Lowest digit: {matchDigit} at {snapshot.percentages[matchDigit].toFixed(1)}%</small><small>Even/Odd: {snapshot.digits.filter(digit => digit % 2 === 0).length} / {snapshot.digits.filter(digit => digit % 2 === 1).length}</small><div className='vt-action-row'><button className='vt-button vt-button--soft' onClick={() => { setMarketFilter(snapshot.symbol); selectTab('Manuals Trade'); }}>Manual Trade</button><button className='vt-button vt-button--soft' onClick={() => { setFreebotMarket(snapshot.symbol); selectTab('Bot Builder'); }}>Freebot</button><button className='vt-button vt-button--soft' onClick={() => { setMarketFilter(snapshot.symbol); selectTab('Bot Builder'); }}>Bot Builder</button></div></article>; })}</div>{Object.keys(markets).length === 0 && <div className='vt-empty-card'>Waiting for live market ticks to rank available symbols.</div>}</section>;
        }
    };

    const digitSnapshot = selectedMarket;
    const activeMainTab = activeTab === 'Dashboard' ? 'Dashboard' : 'Bot Builder';

    return (
        <>
            {!entered ? (
                <div className='vt-splash'>
                    <div className='vt-splash__card'><div className='vt-brand-mark'>V</div><span className='vt-eyebrow'>DERIV TRADING WORKSPACE</span><h1>Welcome to Viitrader</h1><p>Your live market workspace for analysis, direct bot execution, and Deriv account access.</p><div className='vt-boot-status'><span className={`vt-status-dot vt-status-dot--${connection}`} /><div><b>{connection === 'connected' ? 'Market feed connected' : connection === 'connecting' ? 'Connecting to Deriv' : 'Workspace boot sequence'}</b><small>{connectionMessage || 'Preparing your Viitrader workspace and live analysis tools.'}</small></div></div><div className='vt-splash__loader'><span /></div><button className='vt-button vt-button--primary vt-button--large' onClick={() => setEntered(true)}>Enter workspace</button><small>Live trades remain disabled until you authorize a Deriv API token.</small></div>
                </div>
            ) : (
                <main className='vt-shell'>
                    <header className='vt-header'><a className='vt-logo' href='#dashboard' onClick={event => { event.preventDefault(); selectTab('Dashboard'); }}><span className='vt-brand-mark vt-brand-mark--small'>V</span><span><b>VIITRADER</b><small>MARKET WORKSPACE</small></span></a><div className='vt-header__center'><span className={`vt-connection-pill vt-connection-pill--${connection}`}><i />{connection}</span><span className={authorized ? 'vt-authorized' : ''}>{authorized ? 'Account authorized' : 'Public market feed'}</span></div><div className='vt-header__actions'><button className='vt-button vt-button--header' onClick={() => void connect()}>Reconnect</button></div></header>
                    <nav className='vt-nav' aria-label='Main navigation'>{TABS.map(tab => <button key={tab} onClick={() => selectTab(tab)} className={activeMainTab === tab ? 'is-active' : ''}>{tab}</button>)}</nav>
                    <div className='vt-account-bar'><div className='vt-api-token'><label htmlFor='vt-token'>Deriv API token</label><input id='vt-token' type='password' autoComplete='off' value={token} onChange={event => { setToken(event.target.value); sessionStorage.setItem('viitrader_api_token', event.target.value); setAuthorized(false); }} placeholder='Paste a token with trading permission' /><button className='vt-button vt-button--primary' disabled={connection !== 'connected' || !token.trim()} onClick={() => void authorize()}>{authorized ? 'Re-authorize' : 'Authorize'}</button>{token && <button className='vt-clear-token' onClick={() => { setToken(''); sessionStorage.removeItem('viitrader_api_token'); setAuthorized(false); }}>Clear token</button>}</div><p>{tradeMessage}</p></div>
                    <div className='vt-workspace'><aside className={`vt-dock ${digitPanelOpen ? 'is-open' : ''}`}><button className='vt-dock-toggle' title='Toggle Digit Distribution' aria-label='Toggle Digit Distribution' onClick={() => setDigitPanelOpen(open => !open)} aria-expanded={digitPanelOpen}><span>◉</span><b>Digit Distribution</b><i>{digitPanelOpen ? '‹' : '›'}</i></button>{digitPanelOpen && <div className='vt-dock-content'><label className='vt-field'>Market<select value={marketFilter} onChange={event => setMarketFilter(event.target.value)}>{DERIV_MARKETS.map(market => <option key={market.symbol} value={market.symbol}>{market.label}</option>)}</select></label>{DigitAnalysis({ snapshot: digitSnapshot })}</div>}</aside><div className='vt-main-content'><div className='vt-page-heading'><div><span className='vt-eyebrow'>{activeTab === 'Dashboard' ? 'YOUR LIVE WORKSPACE' : 'VIITRADER WORKSPACE'}</span><h1>{activeTab}</h1></div><span className='vt-market-count'>{Object.values(markets).filter(market => market.tickCount > 0).length} / {DERIV_MARKETS.length} markets streaming</span></div>{renderContent()}</div></div>
                </main>
            )}
        </>
    );
};

export default ViitraderWorkspace;
