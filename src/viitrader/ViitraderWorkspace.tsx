import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '@/hooks/useStore';
import Main from '@/pages/main';
import BotBuilder from '@/pages/bot-builder';
import { DERIV_MARKETS, DerivLiveClient, TickSnapshot } from './deriv-live-client';
import { getSbotStrategy, getVbotStrategy, Strategy, TradeSide } from './strategies';
import './viitrader.scss';

type WorkspaceTab =
    | 'Dashboard'
    | 'Bulk Trade'
    | 'Bot Builder'
    | 'Terminal'
    | 'Bot Builder 2'
    | 'Manuals Trade'
    | 'Freebot'
    | 'AI Scanner';
type LogEntry = { id: number; time: string; level: string; message: string; data?: unknown };

const TABS: WorkspaceTab[] = [
    'Dashboard',
    'Bulk Trade',
    'Bot Builder',
    'Terminal',
    'Bot Builder 2',
    'Manuals Trade',
    'Freebot',
    'AI Scanner',
];
const APP_ID_DEFAULT = process.env.NEXT_PUBLIC_DERIV_APP_ID ?? '';

const parseNumber = (value: string, fallback: number) => {
    const number = Number(value);
    return Number.isFinite(number) ? number : fallback;
};

const createStrategyXml = (strategy: Strategy, stake: number, takeProfit: number, stopLoss: number) => {
    const xmlText = `<?xml version="1.0" encoding="UTF-8"?>
<xml xmlns="http://www.w3.org/1999/xhtml" collection="false" is_dbot="true">
  <variables></variables>
  <block type="trade_definition" x="0" y="0">
    <statement name="TRADE_OPTIONS">
      <block type="trade_definition_market" deletable="false" movable="false">
        <field name="MARKET_LIST">volidx</field><field name="SUBMARKET_LIST">random_index</field><field name="SYMBOL_LIST">${strategy.symbol}</field>
        <next><block type="trade_definition_tradetype" deletable="false" movable="false">
          <field name="TRADETYPECAT_LIST">digits</field><field name="TRADETYPE_LIST">overunder</field>
          <next><block type="trade_definition_contracttype" deletable="false" movable="false"><field name="TYPE_LIST">both</field>
            <next><block type="trade_definition_candleinterval" deletable="false" movable="false"><field name="CANDLEINTERVAL_LIST">60</field>
              <next><block type="trade_definition_restartbuysell" deletable="false" movable="false"><field name="TIME_MACHINE_ENABLED">FALSE</field>
                <next><block type="trade_definition_restartonerror" deletable="false" movable="false"><field name="RESTARTONERROR">TRUE</field></block></next>
              </block></next>
            </block></next>
          </block></next>
        </block></next>
      </block>
    </statement>
    <statement name="SUBMARKET">
      <block type="trade_definition_tradeoptions">
        <mutation has_first_barrier="false" has_second_barrier="false" has_prediction="true"></mutation>
        <field name="DURATIONTYPE_LIST">t</field><field name="CURRENCY_LIST">USD</field>
        <value name="DURATION"><shadow type="math_number_positive"><field name="NUM">1</field></shadow></value>
        <value name="AMOUNT"><shadow type="math_number_positive"><field name="NUM">${stake}</field></shadow></value>
        <field name="AMOUNT_LIMITS"></field>
        <value name="PREDICTION"><shadow type="math_number_positive"><field name="NUM">${strategy.barrier}</field></shadow></value>
      </block>
    </statement>
    <comment pinned="false" h="140" w="360">Viitrader Sbot setup: ${strategy.side.toUpperCase()} ${strategy.barrier}; recovery ${strategy.side.toUpperCase()} ${strategy.recoveryBarrier}; second-most-frequent entry digit ${strategy.entryDigit}; Martingale x2 after loss; Take Profit ${takeProfit}; Stop Loss ${stopLoss}. Review and complete the money-management blocks before running.</comment>
  </block>
  <block type="before_purchase" x="0" y="500"><statement name="BEFORE_PURCHASE_STACK"><block type="purchase"><field name="PURCHASE_LIST">${strategy.side === 'over' ? 'DIGITOVER' : 'DIGITUNDER'}</field></block></statement></block>
</xml>`;
    return xmlText;
};

const formatTime = () => new Date().toLocaleTimeString();

const ViitraderWorkspace = () => {
    const [entered, setEntered] = useState(false);
    const [activeTab, setActiveTab] = useState<WorkspaceTab>('Dashboard');
    const [appId, setAppId] = useState(() => localStorage.getItem('viitrader_app_id') || APP_ID_DEFAULT);
    const [token, setToken] = useState(() => sessionStorage.getItem('viitrader_api_token') || '');
    const [connection, setConnection] = useState<'connecting' | 'connected' | 'disconnected' | 'error'>('disconnected');
    const [connectionMessage, setConnectionMessage] = useState('');
    const [authorized, setAuthorized] = useState(false);
    const [accountCurrency, setAccountCurrency] = useState('');
    const [markets, setMarkets] = useState<Record<string, TickSnapshot>>({});
    const [logs, setLogs] = useState<LogEntry[]>([]);
    const [marketFilter, setMarketFilter] = useState('R_10');
    const [digitPanelOpen, setDigitPanelOpen] = useState(true);
    const [vbotPopupOpen, setVbotPopupOpen] = useState(false);
    const [loadedStrategy, setLoadedStrategy] = useState<Strategy | null>(null);
    const [stake, setStake] = useState('1');
    const [takeProfit, setTakeProfit] = useState('10');
    const [stopLoss, setStopLoss] = useState('10');
    const [running, setRunning] = useState(false);
    const [tradeBusy, setTradeBusy] = useState(false);
    const [netProfit, setNetProfit] = useState(0);
    const [currentStake, setCurrentStake] = useState(1);
    const [tradeMessage, setTradeMessage] = useState('Connect and authorize a Deriv account to enable live execution.');
    const [manualSide, setManualSide] = useState<TradeSide>('over');
    const [manualBarrier, setManualBarrier] = useState('2');
    const [bulkMarkets, setBulkMarkets] = useState('R_10, R_25');
    const [watchMessage, setWatchMessage] = useState('Load a Vbot signal to start its live percentage watch.');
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
    const store = useStore();

    const addLog = useCallback((level: string, message: string, data?: unknown) => {
        const entry = { id: ++logIdRef.current, time: formatTime(), level, message, data };
        setLogs(current => [entry, ...current].slice(0, 250));
    }, []);

    const connect = useCallback(async () => {
        clientRef.current?.disconnect();
        setAuthorized(false);
        setMarkets({});
        const client = new DerivLiveClient(appId.trim(), {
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
                    setTradeMessage('Take-profit limit reached. Live execution has stopped.');
                } else if (nextTotal <= -Math.abs(parseNumber(riskSettingsRef.current.stopLoss, 10))) {
                    setRunning(false);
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
    }, [addLog, appId]);

    useEffect(() => {
        if (appId.trim()) void connect();
        return () => clientRef.current?.disconnect();
    }, [appId, connect]);

    useEffect(() => {
        document.body.classList.add('viitrader-mode');
        return () => document.body.classList.remove('viitrader-mode');
    }, []);

    useEffect(() => {
        if (activeTab === 'Bot Builder 2') setVbotPopupOpen(true);
    }, [activeTab]);

    useEffect(() => {
        if (activeTab !== 'Bot Builder') return;
        const xml = sessionStorage.getItem('viitrader_import_xml');
        if (!xml) return;

        let attempts = 0;
        const importInterval = window.setInterval(() => {
            attempts += 1;
            const Blockly = (window as any).Blockly;
            const workspace = Blockly?.derivWorkspace;
            const textToDom = Blockly?.utils?.xml?.textToDom ?? Blockly?.Xml?.textToDom;
            if (!workspace?.clear || !textToDom || !Blockly?.Xml?.domToWorkspace) {
                if (attempts >= 40) {
                    window.clearInterval(importInterval);
                    setTradeMessage('Blockly did not finish loading. The XML strategy can still be exported and loaded manually.');
                    addLog('error', 'Timed out waiting for the Deriv Blockly workspace before XML import.');
                }
                return;
            }

            window.clearInterval(importInterval);
            try {
                const xmlDom = textToDom(xml);
                if (!xmlDom.getElementsByTagName('block').length) {
                    throw new Error('The generated XML does not contain any Blockly blocks.');
                }
                if (workspace.getAllBlocks?.().length && !window.confirm('Loading this Sbot strategy will replace the current Bot Builder workspace. Continue?')) {
                    sessionStorage.removeItem('viitrader_import_xml');
                    setTradeMessage('XML import cancelled. Your existing Bot Builder workspace was kept.');
                    return;
                }
                workspace.clear();
                Blockly.Xml.domToWorkspace(xmlDom, workspace);
                sessionStorage.removeItem('viitrader_import_xml');
                setTradeMessage('Sbot XML loaded into the Deriv Bot Builder workspace.');
                addLog('success', 'Sbot XML strategy loaded into the Deriv Blockly workspace.');
            } catch (error) {
                sessionStorage.removeItem('viitrader_import_xml');
                const message = error instanceof Error ? error.message : 'Unable to load the XML into Blockly.';
                setTradeMessage(`XML download is available; workspace import failed: ${message}`);
                addLog('error', `XML workspace import failed: ${message}`);
            }
        }, 250);
        return () => window.clearInterval(importInterval);
    }, [activeTab, addLog]);

    const selectedMarket = markets[marketFilter];
    const availableMarkets = useMemo(() => new Set<string>(DERIV_MARKETS.map(market => market.symbol)), []);
    const sbotOpportunities = useMemo(
        () =>
            Object.values(markets)
                .filter(snapshot => snapshot.tickCount >= 10)
                .map(getSbotStrategy)
                .filter((strategy): strategy is Strategy => Boolean(strategy)),
        [markets]
    );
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
        async (symbol: string, side: TradeSide, barrier: number, amount = currentStake, recoveryBarrier?: number) => {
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
            if (!Number.isInteger(barrier) || barrier < 0 || barrier > 9) {
                setTradeMessage('Enter a whole-number barrier from 0 to 9.');
                addLog('error', 'Trade rejected because the barrier must be a digit from 0 to 9.');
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
                await clientRef.current.buyDigitContract({
                    symbol,
                    contractType: side === 'over' ? 'DIGITOVER' : 'DIGITUNDER',
                    barrier,
                    stake: safeStake,
                    currency: accountCurrency,
                });
                return true;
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
            return settled;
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
        if (tab === 'Bot Builder') {
            store.dashboard.setActiveTab(1);
        } else {
            store.dashboard.setActiveTab(0);
        }
    };

    const loadVbotConfig = (strategy: Strategy) => {
        excludedMarketsRef.current.delete(strategy.symbol);
        pendingRecoveryRef.current = null;
        setLoadedStrategy(strategy);
        setMarketFilter(strategy.symbol);
        previousWatchPercentRef.current = null;
        setWatchMessage(`Monitoring ${strategy.symbol} as soon as its live tick stream updates.`);
        setVbotPopupOpen(false);
        setTradeMessage('Vbot JSON configuration loaded. Authorize your account before selecting Run.');
        addLog('success', 'Vbot JSON configuration loaded into Bot Builder 2.', strategy);
    };

    const buildSbotXml = (strategy: Strategy) =>
        createStrategyXml(strategy, parseNumber(stake, 1), parseNumber(takeProfit, 10), parseNumber(stopLoss, 10));

    const sendXmlToBuilder = (strategy: Strategy) => {
        const xml = buildSbotXml(strategy);
        sessionStorage.setItem('viitrader_import_xml', xml);
        selectTab('Bot Builder');
    };

    const downloadSbotXml = (strategy: Strategy) => {
        const file = new Blob([buildSbotXml(strategy)], { type: 'application/xml' });
        const url = URL.createObjectURL(file);
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = `viitrader-sbot-${strategy.symbol.toLowerCase()}.xml`;
        anchor.click();
        URL.revokeObjectURL(url);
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

    const StrategyCard = ({ strategy, label = 'Sbot setup', itemKey }: { strategy: Strategy; label?: string; itemKey: string }) => (
        <article className='vt-strategy-card' key={itemKey}>
            <div className='vt-strategy-card__top'><span className='vt-symbol-pill'>{strategy.symbol}</span><span className='vt-signal-pill'>{label}</span></div>
            <h3>{strategy.side === 'over' ? `Over ${strategy.barrier}` : `Under ${strategy.barrier}`}</h3>
            <p>Recovery: {strategy.side === 'over' ? 'Over' : 'Under'} {strategy.recoveryBarrier} <span>·</span> Entry point: {strategy.entryDigit}</p>
            <p>Target digits: {(strategy.side === 'over' ? [0, 1, 2] : [7, 8, 9]).map(digit => `${digit} ${strategy.percentages[digit].toFixed(1)}%`).join(' / ')}</p>
            <div className='vt-action-row'>
                <button className='vt-button vt-button--soft' onClick={() => downloadSbotXml(strategy)}>Export XML</button>
                <button className='vt-button vt-button--primary' onClick={() => sendXmlToBuilder(strategy)}>Load to Bot Builder</button>
            </div>
        </article>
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
                        </section>
                    </div>
                );
            case 'Bulk Trade':
                return <section className='vt-card vt-work-card'><span className='vt-eyebrow'>LIVE ORDER ENTRY</span><h2>Bulk Trade</h2><p>Submit one live digit contract per listed market. Each order uses your current stake and authorized Deriv account.</p><label className='vt-field'>Markets, separated by commas<input value={bulkMarkets} onChange={event => setBulkMarkets(event.target.value)} placeholder='R_10, R_25' /></label><div className='vt-inline-fields'><label className='vt-field'>Contract side<select value={manualSide} onChange={event => setManualSide(event.target.value as TradeSide)}><option value='over'>Digit Over</option><option value='under'>Digit Under</option></select></label><label className='vt-field'>Barrier<input type='number' min='0' max='9' value={manualBarrier} onChange={event => setManualBarrier(event.target.value)} /></label></div>{RiskControls()}<button disabled={!authorized || tradeBusy} className='vt-button vt-button--primary' onClick={async () => { const symbols = [...new Set(bulkMarkets.split(',').map(value => value.trim().toUpperCase()).filter(symbol => availableMarkets.has(symbol)))]; if (!symbols.length) { setTradeMessage('Enter one or more supported Volatility market symbols.'); return; } for (const symbol of symbols) { const result = await executeTrade(symbol, manualSide, parseNumber(manualBarrier, 2)); if (!result) break; } }}>Place Bulk Orders</button><p className='vt-helper-text'>Only verified Volatility symbols are accepted. Orders are submitted sequentially; one unsettled contract blocks the next.</p></section>;
            case 'Bot Builder':
                return <section className='vt-native-builder'><div className='vt-builder-host__title'><div><span className='vt-eyebrow'>DERIV BLOCKLY</span><h2>Bot Builder</h2></div><span>Use the Deriv Blockly workspace below. XML strategies can be loaded from Freebot.</span></div><Main /><BotBuilder /></section>;
            case 'Terminal':
                return <section className='vt-card vt-terminal'><div className='vt-card__heading'><div><span className='vt-eyebrow'>DERIV WEBSOCKET</span><h2>Terminal</h2></div><span className='vt-terminal-status'><i />{connection}</span></div><p>Live API activity, market ticks, account authorization, and contract execution events.</p><div className='vt-log-list'>{logs.map(log => <div key={log.id} className={`vt-log vt-log--${log.level}`}><time>{log.time}</time><b>{log.level.toUpperCase()}</b><span>{log.message}</span>{log.data !== undefined && <pre>{JSON.stringify(log.data, null, 2)}</pre>}</div>)}{logs.length === 0 && <div className='vt-log-empty'>Waiting for Deriv API events…</div>}</div><button className='vt-button vt-button--soft' onClick={() => setLogs([])}>Clear terminal</button></section>;
            case 'Bot Builder 2':
                return <section className='vt-card vt-vbot'><div className='vt-card__heading'><div><span className='vt-eyebrow'>NO-XML EXECUTION ENGINE</span><h2>Bot Builder 2 <span className='vt-ai-badge'>Vbot AI</span></h2></div><span className='vt-live-label'><i />Live scan</span></div><p>Vbot scans standard and 1-second Volatility markets for digit groups below 9.8%. Loading a signal creates a JSON configuration; trades require your explicit Run action.</p><div className='vt-signal-grid'>{vbotOpportunities.map(strategy => <article key={strategy.symbol} className='vt-strategy-card'><div className='vt-strategy-card__top'><span className='vt-symbol-pill'>{strategy.symbol}</span><span className='vt-signal-pill'>Under 9.8%</span></div><h3>{strategy.side === 'over' ? `Over ${strategy.barrier}` : `Under ${strategy.barrier}`}</h3><p>Recovery {strategy.side === 'over' ? 'Over' : 'Under'} {strategy.recoveryBarrier} · Minimum-frequency entry {strategy.entryDigit}</p><div className='vt-action-row'><button className='vt-button vt-button--soft' onClick={() => downloadVbotJson(strategy)}>Export JSON</button><button className='vt-button vt-button--primary' onClick={() => loadVbotConfig(strategy)}>Load to Bot Builder 2</button></div></article>)}{vbotOpportunities.length === 0 && <div className='vt-empty-card'>Collecting live ticks. Vbot evaluates setups after at least 10 ticks; scanning continues as market data arrives.</div>}</div><div className='vt-vbot-config'><h3>Loaded Vbot configuration</h3>{loadedStrategy ? <p>{loadedStrategy.symbol} · {loadedStrategy.side.toUpperCase()} {loadedStrategy.barrier} · recovery {loadedStrategy.side.toUpperCase()} {loadedStrategy.recoveryBarrier} · entry {loadedStrategy.entryDigit}</p> : <p>No configuration loaded. Choose a signal above to configure Vbot.</p>}{RiskControls()}<div className='vt-watch-banner'><b>Post-load percentage watch</b><span>{watchMessage}</span></div><div className='vt-action-row'><button disabled={!loadedStrategy || !authorized || running || tradeBusy} className='vt-button vt-button--primary' onClick={startVbot}>Run</button><button disabled={!running} className='vt-button vt-button--soft' onClick={() => { setRunning(false); setTradeMessage('Vbot has been stopped.'); }}>Stop</button><span className='vt-helper-text'>Martingale x2 · Session P/L {netProfit.toFixed(2)} USD</span></div></div></section>;
            case 'Manuals Trade':
                return <section className='vt-card vt-work-card'><span className='vt-eyebrow'>USER-CONTROLLED ORDER</span><h2>Manuals Trade</h2><p>Place a single one-tick Deriv digit contract. Confirm your symbol, side, barrier, and stake before submitting.</p><label className='vt-field'>Market<select value={marketFilter} onChange={event => setMarketFilter(event.target.value)}>{DERIV_MARKETS.map(market => <option key={market.symbol} value={market.symbol}>{market.label} ({market.symbol})</option>)}</select></label><div className='vt-inline-fields'><label className='vt-field'>Direction<select value={manualSide} onChange={event => setManualSide(event.target.value as TradeSide)}><option value='over'>Digit Over</option><option value='under'>Digit Under</option></select></label><label className='vt-field'>Barrier digit<input type='number' min='0' max='9' value={manualBarrier} onChange={event => setManualBarrier(event.target.value)} /></label></div>{RiskControls()}<div className='vt-confirm-banner'>Real-money orders are sent to Deriv using your authorized token. Check your account and risk limits before proceeding.</div><button disabled={!authorized || tradeBusy} className='vt-button vt-button--primary' onClick={() => void executeTrade(marketFilter, manualSide, parseNumber(manualBarrier, 2), parseNumber(stake, 1))}>{tradeBusy ? 'Contract in progress…' : `Buy ${manualSide === 'over' ? 'Over' : 'Under'} ${manualBarrier}`}</button></section>;
            case 'Freebot':
                return <section className='vt-card vt-freebot'><div className='vt-card__heading'><div><span className='vt-eyebrow'>XML BOT HANDOFF</span><h2>Freebot <span className='vt-freebot-badge'>Sbot</span></h2></div><span className='vt-live-label'><i />Live scan</span></div><p>Sbot scans live tick frequencies for Over 2 and Under 7 setups. Target digits must each remain below 10%; recovery contracts use Over 3 or Under 6.</p>{RiskControls()}<div className='vt-signal-grid'>{sbotOpportunities.map(strategy => StrategyCard({ strategy, itemKey: strategy.symbol }))}{sbotOpportunities.length === 0 && <div className='vt-empty-card'>No qualifying Sbot setup yet. At least 10 live ticks are required before evaluating a market.</div>}</div><div className='vt-helper-text'>The XML handoff initializes Deriv Blockly blocks and records the selected setup, recovery rule, and risk settings. Review and complete the workspace strategy before running it.</div></section>;
            case 'AI Scanner':
                return <section className='vt-card vt-scanner'><div className='vt-card__heading'><div><span className='vt-eyebrow'>LIVE MARKET COMPARISON</span><h2>AI Scanner <span className='vt-ai-badge'>AI</span></h2></div><span className='vt-live-label'><i />Deriv live data</span></div><p>Market rankings use observed tick frequencies only. These statistics are not a prediction or a guarantee of future outcomes.</p><div className='vt-market-grid'>{Object.values(markets).filter(snapshot => snapshot.tickCount > 0).sort((a, b) => Math.min(...a.percentages) - Math.min(...b.percentages)).map(snapshot => { const matchDigit = snapshot.percentages.indexOf(Math.min(...snapshot.percentages)); const sbot = getSbotStrategy(snapshot); return <article key={snapshot.symbol} className='vt-market-tile vt-scanner-tile'><span>{DERIV_MARKETS.find(market => market.symbol === snapshot.symbol)?.group}</span><strong>{snapshot.symbol}</strong><b>{snapshot.tickCount} live ticks</b><small>Lowest digit: {matchDigit} at {snapshot.percentages[matchDigit].toFixed(1)}%</small><small>Even/Odd: {snapshot.digits.filter(digit => digit % 2 === 0).length} / {snapshot.digits.filter(digit => digit % 2 === 1).length}</small><small>{sbot ? `Opportunity: ${sbot.side} ${sbot.barrier}` : 'No Sbot threshold match'}</small><div className='vt-action-row'><button className='vt-button vt-button--soft' onClick={() => { setMarketFilter(snapshot.symbol); selectTab('Manuals Trade'); }}>Manual Trade</button><button className='vt-button vt-button--soft' onClick={() => { setMarketFilter(snapshot.symbol); selectTab('Freebot'); }}>Sbot</button><button className='vt-button vt-button--soft' onClick={() => { setMarketFilter(snapshot.symbol); selectTab('Bot Builder 2'); }}>Vbot</button></div></article>; })}</div>{Object.keys(markets).length === 0 && <div className='vt-empty-card'>Waiting for live market ticks to rank available symbols.</div>}</section>;
        }
    };

    const digitSnapshot = selectedMarket;

    return (
        <>
            {!entered ? (
                <div className='vt-splash'>
                    <div className='vt-splash__card'><div className='vt-brand-mark'>V</div><span className='vt-eyebrow'>DERIV TRADING WORKSPACE</span><h1>Welcome to Viitrader</h1><p>Your live market workspace for digit analysis, custom bot handoffs, and Deriv execution.</p><div className='vt-boot-status'><span className={`vt-status-dot vt-status-dot--${connection}`} /><div><b>{connection === 'connected' ? 'Market feed connected' : connection === 'connecting' ? 'Connecting to Deriv' : 'Workspace boot sequence'}</b><small>{connectionMessage || 'Preparing your Viitrader workspace and live analysis tools.'}</small></div></div><div className='vt-splash__loader'><span /></div><button className='vt-button vt-button--primary vt-button--large' onClick={() => setEntered(true)}>Enter workspace</button><small>Live trades remain disabled until you authorize a Deriv API token.</small></div>
                </div>
            ) : (
                <main className='vt-shell'>
                    <header className='vt-header'><a className='vt-logo' href='#dashboard' onClick={event => { event.preventDefault(); selectTab('Dashboard'); }}><span className='vt-brand-mark vt-brand-mark--small'>V</span><span><b>VIITRADER</b><small>MARKET WORKSPACE</small></span></a><div className='vt-header__center'><span className={`vt-connection-pill vt-connection-pill--${connection}`}><i />{connection}</span><span className={authorized ? 'vt-authorized' : ''}>{authorized ? 'Account authorized' : 'Public market feed'}</span></div><div className='vt-header__actions'><label className='vt-appid'>App ID<input aria-label='Deriv App ID' value={appId} onChange={event => { setAppId(event.target.value); localStorage.setItem('viitrader_app_id', event.target.value); }} placeholder='Your Deriv App ID' /></label><button className='vt-button vt-button--header' onClick={() => void connect()}>Reconnect</button></div></header>
                    <nav className='vt-nav' aria-label='Main navigation'>{TABS.map(tab => <button key={tab} onClick={() => selectTab(tab)} className={activeTab === tab ? 'is-active' : ''}>{tab === 'Bot Builder' ? 'Bot Builder' : tab}{tab === 'Bot Builder 2' && <span className='vt-nav-badge'>Vbot</span>}</button>)}</nav>
                    <div className='vt-account-bar'><div className='vt-api-token'><label htmlFor='vt-token'>Deriv API token</label><input id='vt-token' type='password' autoComplete='off' value={token} onChange={event => { setToken(event.target.value); sessionStorage.setItem('viitrader_api_token', event.target.value); setAuthorized(false); }} placeholder='Paste a token with trading permission' /><button className='vt-button vt-button--primary' disabled={connection !== 'connected' || !token.trim()} onClick={() => void authorize()}>{authorized ? 'Re-authorize' : 'Authorize'}</button>{token && <button className='vt-clear-token' onClick={() => { setToken(''); sessionStorage.removeItem('viitrader_api_token'); setAuthorized(false); }}>Clear token</button>}</div><p>{tradeMessage}</p></div>
                    <div className='vt-workspace'><aside className={`vt-dock ${digitPanelOpen ? 'is-open' : ''}`}><button className='vt-dock-toggle' title='Toggle Digit Distribution' aria-label='Toggle Digit Distribution' onClick={() => setDigitPanelOpen(open => !open)} aria-expanded={digitPanelOpen}><span>◉</span><b>Digit Distribution</b><i>{digitPanelOpen ? '‹' : '›'}</i></button>{digitPanelOpen && <div className='vt-dock-content'><label className='vt-field'>Market<select value={marketFilter} onChange={event => setMarketFilter(event.target.value)}>{DERIV_MARKETS.map(market => <option key={market.symbol} value={market.symbol}>{market.label}</option>)}</select></label>{DigitAnalysis({ snapshot: digitSnapshot })}</div>}</aside><div className='vt-main-content'><div className='vt-page-heading'><div><span className='vt-eyebrow'>{activeTab === 'Dashboard' ? 'YOUR LIVE WORKSPACE' : 'VIITRADER WORKSPACE'}</span><h1>{activeTab}</h1></div><span className='vt-market-count'>{Object.values(markets).filter(market => market.tickCount > 0).length} / {DERIV_MARKETS.length} markets streaming</span></div>{renderContent()}</div></div>
                    {activeTab === 'Bot Builder 2' && vbotPopupOpen && <div className='vt-modal-backdrop' role='presentation' onClick={() => setVbotPopupOpen(false)}><section className='vt-vbot-modal' role='dialog' aria-modal='true' aria-labelledby='vt-vbot-modal-title' onClick={event => event.stopPropagation()}><button className='vt-modal-close' onClick={() => setVbotPopupOpen(false)} aria-label='Close Vbot panel'>×</button><span className='vt-ai-badge'>VBOT LIVE ENGINE</span><h2 id='vt-vbot-modal-title'>Scanning live Volatility markets</h2><p>Vbot is watching standard and 1-second indices for digit groups under 9.8%. Load a JSON configuration when a setup appears, then use Run to enable live execution.</p><div className='vt-modal-stats'><b>{Object.values(markets).filter(snapshot => snapshot.tickCount > 0).length} markets connected</b><b>{vbotOpportunities.length} active setups</b></div><button className='vt-button vt-button--primary' onClick={() => setVbotPopupOpen(false)}>View Vbot scanner</button></section></div>}
                </main>
            )}
        </>
    );
};

export default ViitraderWorkspace;
