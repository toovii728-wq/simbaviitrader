import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { observer } from 'mobx-react-lite';
import { generateOAuthURL } from '@/components/shared';
import { api_base } from '@/external/bot-skeleton';
import { CONNECTION_STATUS } from '@/external/bot-skeleton/services/api/observables/connection-status-stream';
import { DBOT_TABS } from '@/constants/bot-contents';
import { useApiBase } from '@/hooks/useApiBase';
import { useStore } from '@/hooks/useStore';
import BotBuilder from '@/pages/bot-builder/bot-builder';
import { buildAiStrategyXml, type AiStrategy } from './ai-strategy-xml';
import './fresh-trading-workspace.scss';

type Tab = 'Dashboard' | 'Free Bots' | 'Analysis Tool' | 'AI Scanner' | 'Manual Trading' | 'Bulk Trade' | 'Transactions' | 'Charts' | 'Bot Builder' | 'Tutorials';
type Market = { symbol: string; name: string };
type Quote = { symbol: string; name: string; quote: number; lastDigit: number; pipSize: number; epoch: number };
type TradeContract = 'EVEN' | 'ODD' | 'OVER' | 'UNDER' | 'MATCHES' | 'DIFFERS';
type TradeResult = { symbol: string; contractId?: number; error?: string };
type LiveTransaction = { contractId: number; symbol: string; contractType: string; buyPrice?: number; payout?: number; profit?: number; status: string; entrySpot?: number; currentSpot?: number; exitSpot?: number };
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
        const symbols = [...new Set(markets.map(item => item.symbol).filter(Boolean))];
        const messageStream = api.onMessage?.();
        const listener = messageStream?.subscribe((message: any) => {
            // Deriv messages are delivered as { data }; tolerate a direct payload too.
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

            setDigitHistory(current => ({
                ...current,
                [symbol]: [...(current[symbol] ?? []), lastDigit].slice(-SCAN_TICKS),
            }));
            setQuoteHistory(current => ({
                ...current,
                [symbol]: [...(current[symbol] ?? []), quote].slice(-SCAN_TICKS),
            }));
            setQuotes(current => ({
                ...current,
                [symbol]: {
                    symbol,
                    name: markets.find(item => item.symbol === symbol)?.name ?? symbol,
                    quote,
                    lastDigit,
                    pipSize,
                    epoch: Number(tick.epoch ?? Date.now() / 1000),
                },
            }));
        });

        // Subscribe one by one and retain each subscription ID so cleanup can
        // reliably forget it. Parallel fire-and-forget requests can race cleanup.
        const subscribeToMarkets = async () => {
            for (const symbol of symbols) {
                if (disposed) break;
                try {
                    const response = await (api.send as unknown as (request: Record<string, unknown>) => Promise<any>)({
                        ticks: symbol,
                        subscribe: 1,
                    });
                    if (disposed) {
                        const lateId = response?.subscription?.id;
                        if (lateId) api.send({ forget: lateId });
                        break;
                    }
                    if (response?.error) {
                        console.warn('[Analysis Tool] Tick subscription failed for', symbol, response.error.message);
                        continue;
                    }
                    const id = response?.subscription?.id;
                    if (id) subscribedIds.add(String(id));
                } catch (error) {
                    if (!disposed) console.warn('[Analysis Tool] Tick subscription failed for', symbol, error);
                }
            }
        };

        void subscribeToMarkets();

        return () => {
            disposed = true;
            listener?.unsubscribe?.();
            subscribedIds.forEach(id => {
                try { api.send({ forget: id }); } catch (error) {
                    console.warn('[Analysis Tool] Unable to forget tick subscription', id, error);
                }
            });
            subscribedIds.clear();
        };
    }, [connectionStatus, loggedIn, markets]);

    useEffect(() => {
        const api = api_base.api;
        if (!loggedIn || !api) return undefined;
        let disposed = false;
        let transactionSubscriptionId = '';
        const stream = api.onMessage?.();
        const listener = stream?.subscribe((message: any) => {
            const data = message?.data ?? message;
            if (data?.msg_type === 'transaction' && data.transaction) {
                const tx = data.transaction;
                const action = String(tx.action ?? tx.transaction_type ?? '').toLowerCase();
                const contractId = Number(tx.contract_id);
                if (action === 'buy' && Number.isFinite(contractId)) {
                    setTransactions(current => [{
                        contractId, symbol: String(tx.symbol ?? '—'),
                        contractType: String(tx.shortcode ?? tx.longcode ?? 'TRADE'),
                        buyPrice: Math.abs(Number(tx.amount ?? 0)), status: 'OPEN · WAITING FOR CONTRACT RESULT',
                    }, ...current.filter(item => item.contractId !== contractId)].slice(0, 100));
                    void (api.send as unknown as (request: Record<string, unknown>) => Promise<any>)({
                        proposal_open_contract: 1, contract_id: contractId, subscribe: 1,
                    }).catch((error: any) => console.warn('[Transactions] Contract tracking failed', error));
                }
                return;
            }
            if (data?.msg_type !== 'proposal_open_contract' || !data.proposal_open_contract) return;
            const contract = data.proposal_open_contract;
            const contractId = Number(contract.contract_id);
            if (!Number.isFinite(contractId)) return;
            setTransactions(current => [{
                contractId,
                symbol: String(contract.underlying ?? '—'),
                contractType: String(contract.contract_type ?? 'CONTRACT'),
                buyPrice: Number(contract.buy_price),
                payout: Number(contract.payout),
                profit: Number(contract.profit),
                status: contract.status ? String(contract.status).toUpperCase() : (contract.is_sold ? 'SOLD' : 'OPEN'),
                entrySpot: Number(contract.entry_tick ?? contract.entry_spot),
                currentSpot: Number(contract.current_spot),
                exitSpot: Number(contract.exit_tick ?? contract.exit_spot),
            }, ...current.filter(item => item.contractId !== contractId)].slice(0, 100));
        });
        void (api.send as unknown as (request: Record<string, unknown>) => Promise<any>)({
            transaction: 1, subscribe: 1,
        }).then((response: any) => {
            const id = response?.subscription?.id;
            if (disposed && id) api.send({ forget: id });
            else if (id) transactionSubscriptionId = String(id);
        }).catch((error: any) => console.warn('[Transactions] Account transaction feed failed', error));
        return () => {
            disposed = true;
            listener?.unsubscribe?.();
            if (transactionSubscriptionId) {
                try { api.send({ forget: transactionSubscriptionId }); } catch (error) {
                    console.warn('[Transactions] Unable to stop account transaction feed', error);
                }
            }
        };
    }, [loggedIn, connectionStatus]);

    const watchTrade = (trade: any, symbol: string, contract: TradeContract) => {
        const contractId = Number(trade.contract_id);
        if (!contractId) return;
        setTransactions(current => [{
            contractId, symbol, contractType: contract, buyPrice: Number(trade.buy_price),
            payout: Number(trade.payout), profit: 0, status: 'OPEN · WAITING FOR LIVE UPDATES',
        }, ...current.filter(item => item.contractId !== contractId)].slice(0, 100));
        const api = api_base.api;
        if (api) {
            void (api.send as unknown as (request: Record<string, unknown>) => Promise<any>)({
                proposal_open_contract: 1, contract_id: contractId, subscribe: 1,
            }).catch((error: any) => console.warn('[Transactions] Subscription failed', error));
        }
    };

    const quoteList = useMemo(() => markets.map(x => quotes[x.symbol]).filter(Boolean), [markets, quotes]);
    const selectedQuote = quotes[selected] ?? quoteList[0];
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
        const hasSamples = samples.length > 0;
        const over = hasSamples && p[0] < 10 && p[1] < 10 && p[2] < 10 && [7, 8, 9].every(d => p[d] > 10.5);
        const under = hasSamples && [7, 8, 9].every(d => p[d] < 10) && [0, 1, 2].every(d => p[d] > 10.5);
        const even = hasSamples && highOddDigit.pct >= 11.5 && lowOdd.pct < highOddDigit.pct;
        const odd = hasSamples && highEvenDigit.pct >= 11.5 && lowEven.pct < highEvenDigit.pct;
        const ready = scanMode === 'OVER_UNDER' ? over || under : even || odd;
        return { ...market, samples: samples.length, p, lowOdd, lowEven, highOddDigit, highEvenDigit, middle, over, under, even, odd, ready };
    });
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
        <main className='fresh-platform fresh-app'>
            <aside className='fresh-sidebar'>
                <a className='fresh-brand' href='/'><b>S</b><span>SIMBAVII<span>TRADER</span></span></a>
                <small className='fresh-sidebar-title'>WORKSPACE</small>
                <nav>{NAV.map((item, i) => <button key={item} className={tab === item ? 'active' : ''} onClick={() => chooseTab(item)}><i>{String(i + 1).padStart(2, '0')}</i>{item}{tab === item && <b />}</button>)}</nav>
                <div className='fresh-sidebar-account'><span><i /> DERIV WEBSOCKET</span><small>CONNECTED ACCOUNT</small><strong>{client.loginid}</strong><em>{client.currency || 'Deriv account'}</em></div>
            </aside>
            <section className='fresh-app-main'>
                <header className='fresh-app-header'><div><small>SIMBAVII TRADER / WORKSPACE</small><h1>{tab}</h1></div><span className='fresh-api-pill'><i />{connectionStatus === CONNECTION_STATUS.OPENED ? 'LIVE API' : 'RECONNECTING'}</span></header>
                {tab === 'Transactions' ? <section className='fresh-tool-panel fresh-transactions'><small>LIVE DERIV CONTRACT UPDATES</small><h2>Transactions</h2><p>Trades from Manual Trading, Bulk Trade and AI Scanner appear here. Deriv sends live contract status and final profit or loss.</p>
                    {transactions.length ? <div className='fresh-transaction-list'>{transactions.map(item => <article key={item.contractId}>
                        <header><b>{item.contractType} · {item.symbol}</b><strong className={item.profit !== undefined && item.profit > 0 ? 'is-profit' : item.profit !== undefined && item.profit < 0 ? 'is-loss' : ''}>{item.profit === undefined ? '—' : (item.profit > 0 ? '+' : '') + item.profit.toFixed(2)} {client.currency || 'USD'}</strong></header>
                        <div><span>CONTRACT ID</span><b>{item.contractId}</b></div><div><span>STATUS</span><b>{item.status}</b></div>
                        <div><span>BUY PRICE</span><b>{Number.isFinite(item.buyPrice) ? item.buyPrice!.toFixed(2) : '—'}</b></div><div><span>PAYOUT</span><b>{Number.isFinite(item.payout) ? item.payout!.toFixed(2) : '—'}</b></div>
                        <div><span>ENTRY SPOT</span><b>{Number.isFinite(item.entrySpot) ? item.entrySpot : '—'}</b></div><div><span>CURRENT / EXIT</span><b>{Number.isFinite(item.exitSpot) ? item.exitSpot : Number.isFinite(item.currentSpot) ? item.currentSpot : '—'}</b></div>
                    </article>)}</div> : <div className='fresh-empty'>No trades yet. Run a trade and its transaction will appear here.</div>}
                </section> :
                {tab === 'Bot Builder' ? <div className='fresh-native-builder'><BotBuilder /></div> :
                tab === 'Dashboard' ? <>
                    <section className='fresh-welcome'><div><small>YOUR TRADING COMMAND CENTRE</small><h2>Welcome back.</h2><p>Your Deriv account is connected. Choose a tool to begin.</p></div><b>S</b></section>
                    <div className='fresh-section-title'><h2>Market watch</h2><small>LIVE TICKS FROM DERIV</small></div>
                    <div className='fresh-market-grid'>{markets.slice(0, 8).map(item => { const q = quotes[item.symbol]; return <button key={item.symbol} onClick={() => { setSelected(item.symbol); setTab('Analysis Tool'); }}><span>{item.name}</span><strong>{q ? q.quote.toFixed(q.pipSize) : 'Waiting for tick…'}</strong><small>{q ? 'LAST DIGIT  ' + q.lastDigit : item.symbol}</small></button>; })}</div>
                    <div className='fresh-section-title'><h2>Explore tools</h2><small>SELECT A WORKSPACE</small></div>
                    <div className='fresh-tool-grid'>{NAV.filter(x => x !== 'Dashboard').map((item, i) => <button key={item} onClick={() => chooseTab(item)}><i>{String(i + 1).padStart(2, '0')}</i><b>{item}</b><span>↗</span></button>)}</div>
                </> :
                tab === 'Analysis Tool' ? <section className='fresh-tool-panel fresh-analysis-tool'>
                    <small>LIVE DERIV MARKET INTELLIGENCE</small><h2>Market Analysis</h2>
                    <p>Live tick analysis powered by your connected Deriv account. The red pointer marks the actual last digit from the latest tick. Historical frequencies describe past ticks and do not predict the next result.</p>
                    <label>SELECT MARKET</label><select value={selected} onChange={e => setSelected(e.target.value)}>{markets.map(x => <option key={x.symbol} value={x.symbol}>{x.name}</option>)}</select>
                    <div className='fresh-analysis-overview'>
                        <div><small>CURRENT QUOTE</small><strong>{selectedQuote ? selectedQuote.quote.toFixed(selectedQuote.pipSize) : 'Waiting for live tick…'}</strong></div>
                        <div><small>LAST DIGIT</small><strong className='fresh-current-digit'>{selectedLastDigit ?? '—'}</strong></div>
                        <div><small>TICKS COLLECTED</small><strong>{selectedDigits.length}/1000</strong></div>
                        <span className={connectionStatus === CONNECTION_STATUS.OPENED ? 'is-live' : ''}>{connectionStatus === CONNECTION_STATUS.OPENED ? '● DERIV LIVE FEED' : '○ WAITING FOR DERIV CONNECTION'}</span>
                    </div>
                    <div className='fresh-analysis-card'>
                        <div className='fresh-analysis-heading'><b>DIGIT DISTRIBUTION</b><small>0–9 · LIVE PERCENTAGE</small></div>
                        <div className='fresh-analysis-digit-grid'>{selectedDigitPercentages.map((pct, digit) => <div className={selectedLastDigit === digit ? 'is-last-digit' : ''} key={digit}>
                            <span>{digit}</span><i><b style={{height: Math.max(2, Math.min(100, pct * 5)) + '%'}} /></i><em>{pct.toFixed(1)}%</em>
                            <strong aria-label={selectedLastDigit === digit ? 'Current last digit' : undefined}>{selectedLastDigit === digit ? '▲' : ''}</strong>
                        </div>)}</div>
                        <div className='fresh-analysis-legend'><span><i className='pointer-key' /> Red arrow = latest tick last digit</span><span>{selectedDigits.length} ticks in sample</span></div>
                    </div>
                    <div className='fresh-analysis-card'>
                        <div className='fresh-analysis-heading'><b>MARKET PERCENTAGES</b><small>BASED ON COLLECTED TICKS</small></div>
                        <div className='fresh-analysis-metric'><div><span>EVEN</span><b>{evenPercent.toFixed(1)}%</b><i><b style={{width: evenPercent + '%'}} /></i></div><div><span>ODD</span><b>{oddPercent.toFixed(1)}%</b><i><b style={{width: oddPercent + '%'}} /></i></div></div>
                        <div className='fresh-analysis-metric'><div><span>OVER 4</span><b>{overPercent.toFixed(1)}%</b><i><b style={{width: overPercent + '%'}} /></i></div><div><span>UNDER 5</span><b>{underPercent.toFixed(1)}%</b><i><b style={{width: underPercent + '%'}} /></i></div></div>
                        <div className='fresh-analysis-metric'><div><span>RISE</span><b>{risePercent.toFixed(1)}%</b><i><b style={{width: risePercent + '%'}} /></i></div><div><span>FALL</span><b>{fallPercent.toFixed(1)}%</b><i><b style={{width: fallPercent + '%'}} /></i></div></div>
                    </div>
                    <div className='fresh-analysis-card'>
                        <div className='fresh-analysis-heading'><b>RECENT LAST DIGITS</b><small>NEWEST FIRST</small></div>
                        <div className='fresh-analysis-ticks'>{selectedTickHistory.length ? selectedTickHistory.map((digit, index) => <span className={index === 0 ? 'current' : ''} key={index}>{digit}</span>) : <em>Waiting for the first Deriv tick…</em>}</div>
                    </div>
                </section> :
                tab === 'AI Scanner' ? <section className='fresh-tool-panel fresh-ai-scanner'>
                    <small>LIVE TICK MARKET INTELLIGENCE</small>
                    <h2>AI Scanner</h2>
                    <p>Scans live ticks across available Volatility indices, including Volatility 1s markets when available. Signals can appear before the 1,000-tick target whenever the current sample meets the selected rules. A larger sample provides more context, not a guarantee.</p>
                    <div className='fresh-mode-switch'>
                        <button className={scanMode === 'OVER_UNDER' ? 'active' : ''} onClick={() => setScanMode('OVER_UNDER')}>OVER / UNDER</button>
                        <button className={scanMode === 'EVEN_ODD' ? 'active' : ''} onClick={() => setScanMode('EVEN_ODD')}>EVEN / ODD</button>
                    </div>
                    <div className='fresh-risk-inputs'>
                        <label>TAKE PROFIT ({client.currency || 'USD'})<input type='number' min='0.01' step='0.01' value={risk.takeProfit} onChange={e => setRisk(v => ({ ...v, takeProfit: e.target.value }))}/></label>
                        <label>STOP LOSS ({client.currency || 'USD'})<input type='number' min='0.01' step='0.01' value={risk.stopLoss} onChange={e => setRisk(v => ({ ...v, stopLoss: e.target.value }))}/></label>
                        <label>STAKE ({client.currency || 'USD'})<input type='number' min='0.35' step='0.01' value={risk.stake} onChange={e => setRisk(v => ({ ...v, stake: e.target.value }))}/></label>
                        <label>CONTRACT TICKS<input type='number' min='1' step='1' value={risk.durationTicks} onChange={e => setRisk(v => ({ ...v, durationTicks: e.target.value }))}/></label>
                    </div>
                    <div className='fresh-scan-rules'>{scanMode === 'OVER_UNDER' ? 'OVER 2: digits 0–2 below 10%, digits 7–9 above 10.5%; entry waits for the second-highest percentage digit among 3–8. After a loss, the next contract uses OVER 3. UNDER 7 uses the inverse edge conditions and UNDER 6 recovery.' : 'EVEN: red / lowest percentage entry must be an ODD digit, while the highest ODD digit must be at least 11.5% (green). ODD: red / lowest percentage entry must be an EVEN digit, while the highest EVEN digit must be at least 11.5% (green).'}</div>
                    {loadError && <div className='fresh-error' role='alert'>{loadError}</div>}
                    {tradeStatus && <div className='fresh-trade-status' role='status'>{tradeStatus}</div>}
                    <div className='fresh-scanner-list'>
                        {scanRows.map(row => {
                            const progress = Math.round(row.samples / SCAN_TICKS * 100);
                            const barClass = (digit: number) => {
                                if (scanMode === 'EVEN_ODD') {
                                    if (row.even && digit === row.lowOdd.digit) return 'entry-red';
                                    if (row.even && digit === row.highOddDigit.digit) return 'signal-green';
                                    if (row.odd && digit === row.lowEven.digit) return 'entry-red';
                                    if (row.odd && digit === row.highEvenDigit.digit) return 'signal-green';
                                } else if (row.over || row.under) {
                                    const lowDigits = row.over ? [0, 1, 2] : [7, 8, 9];
                                    const highDigits = row.over ? [7, 8, 9] : [0, 1, 2];
                                    if (lowDigits.includes(digit)) return 'entry-red';
                                    if (highDigits.includes(digit)) return 'signal-green';
                                }
                                return '';
                            };
                            return <div className='fresh-scan-row' key={row.symbol}>
                                <div className='fresh-scan-row-head'><span>{row.name}</span><b>{row.samples}/1000 TICKS {row.ready ? '· MATCH FOUND' : '· SCANNING'}</b></div>
                                <div className='fresh-progress'><i style={{ width: progress + '%' }}/></div>
                                <div className='fresh-digit-bars'>{row.p.map((pct, digit) => <div className={barClass(digit)} key={digit}><small>{digit}</small><i><b style={{ height: Math.max(2, Math.min(100, pct * 5)) + '%' }}/></i><em>{pct.toFixed(1)}%</em></div>)}</div>
                                {scanMode === 'OVER_UNDER' && row.over && <button className='fresh-load-signal' onClick={() => loadSignalIntoBot(row, 'OVER2', row.middle.digit)}>LOAD TO BOT BUILDER · OVER 2 · ENTRY {row.middle.digit}</button>}
                                {scanMode === 'OVER_UNDER' && row.under && <button className='fresh-load-signal' onClick={() => loadSignalIntoBot(row, 'UNDER7', row.middle.digit)}>LOAD TO BOT BUILDER · UNDER 7 · ENTRY {row.middle.digit}</button>}
                                {scanMode === 'EVEN_ODD' && row.even && <button className='fresh-load-signal' onClick={() => loadSignalIntoBot(row, 'EVEN', row.lowOdd.digit)}>LOAD TO BOT BUILDER · EVEN · RED ENTRY {row.lowOdd.digit}</button>}
                                {scanMode === 'EVEN_ODD' && row.odd && <button className='fresh-load-signal' onClick={() => loadSignalIntoBot(row, 'ODD', row.lowEven.digit)}>LOAD TO BOT BUILDER · ODD · RED ENTRY {row.lowEven.digit}</button>}
                                {scanMode === 'OVER_UNDER' && row.over && <button className='fresh-trade-action fresh-signal-trade' disabled={tradeBusy || quotes[row.symbol]?.lastDigit !== row.middle.digit || connectionStatus !== CONNECTION_STATUS.OPENED} onClick={() => executeSignalTrade(row, 'OVER2', row.middle.digit)}>{quotes[row.symbol]?.lastDigit === row.middle.digit ? 'TRADE SIGNAL · OVER 2' : `WAITING FOR ENTRY DIGIT ${row.middle.digit}`}</button>}
                                {scanMode === 'OVER_UNDER' && row.under && <button className='fresh-trade-action fresh-signal-trade' disabled={tradeBusy || quotes[row.symbol]?.lastDigit !== row.middle.digit || connectionStatus !== CONNECTION_STATUS.OPENED} onClick={() => executeSignalTrade(row, 'UNDER7', row.middle.digit)}>{quotes[row.symbol]?.lastDigit === row.middle.digit ? 'TRADE SIGNAL · UNDER 7' : `WAITING FOR ENTRY DIGIT ${row.middle.digit}`}</button>}
                                {scanMode === 'EVEN_ODD' && row.even && <button className='fresh-trade-action fresh-signal-trade' disabled={tradeBusy || quotes[row.symbol]?.lastDigit !== row.lowOdd.digit || connectionStatus !== CONNECTION_STATUS.OPENED} onClick={() => executeSignalTrade(row, 'EVEN', row.lowOdd.digit)}>{quotes[row.symbol]?.lastDigit === row.lowOdd.digit ? 'TRADE SIGNAL · EVEN' : `WAITING FOR ENTRY DIGIT ${row.lowOdd.digit}`}</button>}
                                {scanMode === 'EVEN_ODD' && row.odd && <button className='fresh-trade-action fresh-signal-trade' disabled={tradeBusy || quotes[row.symbol]?.lastDigit !== row.lowEven.digit || connectionStatus !== CONNECTION_STATUS.OPENED} onClick={() => executeSignalTrade(row, 'ODD', row.lowEven.digit)}>{quotes[row.symbol]?.lastDigit === row.lowEven.digit ? 'TRADE SIGNAL · ODD' : `WAITING FOR ENTRY DIGIT ${row.lowEven.digit}`}</button>}
                            </div>;
                        })}
                    </div>
                    <div className='fresh-scan-footnote'>Martingale: OFF · Stake stays fixed. Take Profit and Stop Loss use total bot profit in your account currency. Signals are based on the available sample and may change as new ticks arrive. Review the generated blocks before starting the bot.</div>
                </section> :
                tab === 'Free Bots' ? <section className='fresh-tool-panel'><small>BOT LIBRARY</small><h2>Free Bots</h2><p>A new library for downloadable Deriv Blockly strategies. XML files will be added only after validation against the native Deriv Bot Builder.</p><div className='fresh-empty'>Your new Free Bots library is being prepared.</div></section> :
                tab === 'Manual Trading' ? <section className='fresh-tool-panel fresh-trade-panel'><small>CONNECTED DERIV ACCOUNT</small><h2>Manual Trading</h2><p>Place a single trade using your authenticated Deriv WebSocket connection. Every purchase requires an explicit button press.</p><label>MARKET</label><select value={selected} onChange={e => setSelected(e.target.value)}>{markets.map(x => <option key={x.symbol} value={x.symbol}>{x.name}</option>)}</select><div className='fresh-trade-fields'><label>CONTRACT TYPE<select value={tradeContract} onChange={e => setTradeContract(e.target.value as TradeContract)}><option value='EVEN'>Even</option><option value='ODD'>Odd</option><option value='OVER'>Over</option><option value='UNDER'>Under</option><option value='MATCHES'>Matches</option><option value='DIFFERS'>Differs</option></select></label><label>STAKE ({client.currency || 'USD'})<input type='number' min='0.35' step='0.01' value={risk.stake} onChange={e => setRisk(v => ({ ...v, stake: e.target.value }))}/></label><label>DURATION (TICKS)<input type='number' min='1' step='1' value={risk.durationTicks} onChange={e => setRisk(v => ({ ...v, durationTicks: e.target.value }))}/></label>{['OVER','UNDER','MATCHES','DIFFERS'].includes(tradeContract) && <label>DIGIT / BARRIER<input type='number' min='0' max='9' step='1' value={tradePrediction} onChange={e => setTradePrediction(e.target.value)}/></label>}</div><button className='fresh-trade-action' disabled={tradeBusy || connectionStatus !== CONNECTION_STATUS.OPENED} onClick={executeManualTrade}>{tradeBusy ? 'PLACING TRADE…' : 'BUY CONTRACT'}</button>{tradeStatus && <div className='fresh-trade-status' role='status'>{tradeStatus}</div>}{tradeResults.map(item => <div className='fresh-trade-result' key={item.symbol}>{item.symbol}: {item.contractId ? `Contract ${item.contractId}` : item.error}</div>)}</section> :
                tab === 'Bulk Trade' ? <section className='fresh-tool-panel fresh-trade-panel'><small>CONNECTED DERIV ACCOUNT</small><h2>Bulk Trade</h2><p>Select multiple Synthetic Indices and place one separate contract on each selected market. Trades execute sequentially through your authenticated Deriv connection.</p><div className='fresh-bulk-market-list'>{markets.map(item => <label key={item.symbol}><input type='checkbox' checked={bulkSymbols.includes(item.symbol)} onChange={e => setBulkSymbols(current => e.target.checked ? [...current, item.symbol] : current.filter(symbol => symbol !== item.symbol))}/><span>{item.name}</span><small>{item.symbol}</small></label>)}</div><div className='fresh-trade-fields'><label>CONTRACT TYPE<select value={tradeContract} onChange={e => setTradeContract(e.target.value as TradeContract)}><option value='EVEN'>Even</option><option value='ODD'>Odd</option><option value='OVER'>Over</option><option value='UNDER'>Under</option><option value='MATCHES'>Matches</option><option value='DIFFERS'>Differs</option></select></label><label>STAKE PER MARKET ({client.currency || 'USD'})<input type='number' min='0.35' step='0.01' value={risk.stake} onChange={e => setRisk(v => ({ ...v, stake: e.target.value }))}/></label><label>DURATION (TICKS)<input type='number' min='1' step='1' value={risk.durationTicks} onChange={e => setRisk(v => ({ ...v, durationTicks: e.target.value }))}/></label>{['OVER','UNDER','MATCHES','DIFFERS'].includes(tradeContract) && <label>DIGIT / BARRIER<input type='number' min='0' max='9' step='1' value={tradePrediction} onChange={e => setTradePrediction(e.target.value)}/></label>}</div><div className='fresh-bulk-summary'>{bulkSymbols.length} markets selected · Maximum stake exposure: {(Number(risk.stake) * bulkSymbols.length).toFixed(2)} {client.currency || 'USD'}</div><button className='fresh-trade-action' disabled={tradeBusy || connectionStatus !== CONNECTION_STATUS.OPENED || !bulkSymbols.length} onClick={executeBulkTrades}>{tradeBusy ? 'EXECUTING BULK TRADES…' : `EXECUTE ${bulkSymbols.length} BULK TRADES`}</button>{tradeStatus && <div className='fresh-trade-status' role='status'>{tradeStatus}</div>}{tradeResults.map(item => <div className='fresh-trade-result' key={item.symbol}>{item.symbol}: {item.contractId ? `Contract ${item.contractId}` : item.error}</div>)}</section> :
                tab === 'Charts' ? <section className='fresh-tool-panel'><small>MARKET VISUALIZATION</small><h2>Charts</h2><p>Live quote cards are connected to the Deriv WebSocket feed. The chart workspace is being rebuilt in this new layout.</p><div className='fresh-market-grid'>{quoteList.slice(0, 8).map(q => <div key={q.symbol}><span>{q.name}</span><strong>{q.quote.toFixed(q.pipSize)}</strong><small>LIVE QUOTE</small></div>)}</div></section> :
                <section className='fresh-tool-panel'><small>LEARN THE WORKSPACE</small><h2>Tutorials</h2><p>Step-by-step guides for Synthetic Indices, Blockly bots, analysis and risk controls will live here.</p><div className='fresh-empty'>New tutorials are being prepared.</div></section>}
            </section>
        </main>
    );
});
export default FreshTradingWorkspace;
