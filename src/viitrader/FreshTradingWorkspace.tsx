import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { observer } from 'mobx-react-lite';
import { generateOAuthURL } from '@/components/shared';
import { api_base } from '@/external/bot-skeleton';
import { CONNECTION_STATUS } from '@/external/bot-skeleton/services/api/observables/connection-status-stream';
import { DBOT_TABS } from '@/constants/bot-contents';
import { useApiBase } from '@/hooks/useApiBase';
import { useStore } from '@/hooks/useStore';
import BotBuilder from '@/pages/bot-builder/bot-builder';
import './fresh-trading-workspace.scss';

type Tab = 'Dashboard' | 'Free Bots' | 'Analysis Tool' | 'AI Scanner' | 'Manual Trading' | 'Bulk Trade' | 'Charts' | 'Bot Builder' | 'Tutorials';
type Market = { symbol: string; name: string };
type Quote = { symbol: string; name: string; quote: number; lastDigit: number; pipSize: number; epoch: number };
const NAV: Tab[] = ['Dashboard', 'Free Bots', 'Analysis Tool', 'AI Scanner', 'Manual Trading', 'Bulk Trade', 'Charts', 'Bot Builder', 'Tutorials'];
const FALLBACK: Market[] = [
    { symbol: 'R_10', name: 'Volatility 10 Index' }, { symbol: 'R_25', name: 'Volatility 25 Index' },
    { symbol: 'R_50', name: 'Volatility 50 Index' }, { symbol: 'R_75', name: 'Volatility 75 Index' },
    { symbol: 'R_100', name: 'Volatility 100 Index' }, { symbol: 'BOOM1000', name: 'Boom 1000 Index' },
    { symbol: 'CRASH1000', name: 'Crash 1000 Index' }, { symbol: 'stpRNG', name: 'Step Index' },
];

const SCAN_TICKS = 1000;
const EVEN_DIGITS = [0, 2, 4, 6, 8];
const ODD_DIGITS = [1, 3, 5, 7, 9];
const FreshTradingWorkspace = observer(() => {
    const { client, dashboard } = useStore();
    const { connectionStatus } = useApiBase();
    const loggedIn = Boolean(client?.is_logged_in && client?.loginid);
    const [tab, setTab] = useState<Tab>('Dashboard');
    const [quotes, setQuotes] = useState<Record<string, Quote>>({});
    const [digitHistory, setDigitHistory] = useState<Record<string, number[]>>({});
    const [scanMode, setScanMode] = useState<'OVER_UNDER' | 'EVEN_ODD'>('OVER_UNDER');
    const [risk, setRisk] = useState({ takeProfit: '10', stopLoss: '20' });
    const [selected, setSelected] = useState('R_75');
    const [loginBusy, setLoginBusy] = useState(false);
    const [loginError, setLoginError] = useState('');

    const markets = useMemo<Market[]>(() => {
        const raw = Array.isArray(api_base.active_symbols) ? api_base.active_symbols : [];
        const live = raw.filter((x: any) => /volatility|boom|crash|step/i.test(x.display_name ?? x.market_display_name ?? ''))
            .map((x: any) => ({ symbol: String(x.symbol ?? ''), name: String(x.display_name ?? x.market_display_name ?? x.symbol ?? '') }))
            .filter((x: Market) => x.symbol).slice(0, 18);
        return live.length ? live : FALLBACK;
    }, [connectionStatus]);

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
        if (!loggedIn || connectionStatus !== CONNECTION_STATUS.OPENED || !api_base.api) return undefined;
        const symbols = markets.slice(0, 12);
        const subscriptions: Promise<any>[] = [];
        const listener = api_base.api.onMessage()?.subscribe(({ data }: any) => {
            if (data?.msg_type !== 'tick' || !data.tick?.symbol) return;
            const tick = data.tick;
            const symbol = String(tick.symbol);
            const quote = Number(tick.quote);
            if (!Number.isFinite(quote)) return;
            const pipSize = Math.max(0, Math.min(8, Number(tick.pip_size ?? 2)));
            const digits = quote.toFixed(pipSize).replace('.', '').replace('-', '');
            setDigitHistory(current => ({ ...current, [symbol]: [...(current[symbol] ?? []), Number(digits.slice(-1))].slice(-SCAN_TICKS) }));
            setQuotes(current => ({
                ...current,
                [symbol]: {
                    symbol, name: symbols.find(x => x.symbol === symbol)?.name ?? symbol,
                    quote, lastDigit: Number(digits.slice(-1)), pipSize, epoch: Number(tick.epoch ?? Date.now() / 1000),
                },
            }));
        });
        symbols.forEach(item => {
            const pending = api_base.api?.send({ ticks: item.symbol, subscribe: 1 });
            if (pending && typeof pending.then === 'function') subscriptions.push(pending);
        });
        return () => {
            listener?.unsubscribe?.();
            subscriptions.forEach(pending => pending.then((result: any) => {
                const id = result?.subscription?.id;
                if (id) api_base.api?.send({ forget: id });
            }).catch(() => undefined));
        };
    }, [connectionStatus, loggedIn, markets]);

    const quoteList = useMemo(() => markets.map(x => quotes[x.symbol]).filter(Boolean), [markets, quotes]);
    const selectedQuote = quotes[selected] ?? quoteList[0];
    const volatilityMarkets = markets.filter(x => /volatility/i.test(x.name));
    const scanRows = volatilityMarkets.map(market => {
        const samples = digitHistory[market.symbol] ?? [];
        const counts = Array.from({ length: 10 }, (_, digit) => samples.filter(value => value === digit).length);
        const p = counts.map(count => samples.length ? count * 100 / samples.length : 0);
        const lowOdd = ODD_DIGITS.map(digit => ({ digit, pct: p[digit] })).sort((a, b) => a.pct - b.pct)[0];
        const lowEven = EVEN_DIGITS.map(digit => ({ digit, pct: p[digit] })).sort((a, b) => a.pct - b.pct)[0];
        const highOdd = Math.max(...ODD_DIGITS.map(digit => p[digit]));
        const highEven = Math.max(...EVEN_DIGITS.map(digit => p[digit]));
        const middle = [3, 4, 5, 6, 7, 8].map(digit => ({ digit, pct: p[digit] })).sort((a, b) => b.pct - a.pct)[1];
        const over = samples.length === SCAN_TICKS && p[0] < 10 && p[1] < 10 && p[2] < 10 && [7,8,9].every(d => p[d] > 10.5);
        const under = samples.length === SCAN_TICKS && [7,8,9].every(d => p[d] < 10) && [0,1,2].every(d => p[d] > 10.5);
        const even = samples.length === SCAN_TICKS && highOdd >= 11.5;
        const odd = samples.length === SCAN_TICKS && highEven >= 11.5;
        const ready = scanMode === 'OVER_UNDER' ? over || under : even || odd;
        return { ...market, samples: samples.length, p, lowOdd, lowEven, middle, over, under, even, odd, ready };
    });
    const chooseTab = (next: Tab) => {
        setTab(next);
        if (next === 'Bot Builder') dashboard.setActiveTab(DBOT_TABS.BOT_BUILDER);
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
                {tab === 'Bot Builder' ? <div className='fresh-native-builder'><BotBuilder /></div> :
                tab === 'Dashboard' ? <>
                    <section className='fresh-welcome'><div><small>YOUR TRADING COMMAND CENTRE</small><h2>Welcome back.</h2><p>Your Deriv account is connected. Choose a tool to begin.</p></div><b>S</b></section>
                    <div className='fresh-section-title'><h2>Market watch</h2><small>LIVE TICKS FROM DERIV</small></div>
                    <div className='fresh-market-grid'>{markets.slice(0, 8).map(item => { const q = quotes[item.symbol]; return <button key={item.symbol} onClick={() => { setSelected(item.symbol); setTab('Analysis Tool'); }}><span>{item.name}</span><strong>{q ? q.quote.toFixed(q.pipSize) : 'Waiting for tick…'}</strong><small>{q ? 'LAST DIGIT  ' + q.lastDigit : item.symbol}</small></button>; })}</div>
                    <div className='fresh-section-title'><h2>Explore tools</h2><small>SELECT A WORKSPACE</small></div>
                    <div className='fresh-tool-grid'>{NAV.filter(x => x !== 'Dashboard').map((item, i) => <button key={item} onClick={() => chooseTab(item)}><i>{String(i + 1).padStart(2, '0')}</i><b>{item}</b><span>↗</span></button>)}</div>
                </> :
                tab === 'Analysis Tool' ? <section className='fresh-tool-panel'><small>LIVE MARKET INTELLIGENCE</small><h2>Market analysis</h2><p>Live Deriv tick data. Historical digit activity does not predict the next tick.</p><label>SELECT MARKET</label><select value={selected} onChange={e => setSelected(e.target.value)}>{markets.map(x => <option key={x.symbol} value={x.symbol}>{x.name}</option>)}</select><div className='fresh-stat'><small>CURRENT QUOTE</small><strong>{selectedQuote ? selectedQuote.quote.toFixed(selectedQuote.pipSize) : 'Waiting for live tick…'}</strong><span>{selectedQuote ? 'Last digit: ' + selectedQuote.lastDigit : 'Waiting for Deriv market data.'}</span></div></section> :
                tab === 'AI Scanner' ? <section className='fresh-tool-panel fresh-ai-scanner'><small>1000-TICK MARKET INTELLIGENCE</small><h2>AI Scanner</h2><p>Inakusanya ticks 1,000 kwa kila Volatility index kabla ya kuonyesha masharti. Historical percentages si guarantee ya tick inayofuata.</p><div className='fresh-mode-switch'><button className={scanMode === 'OVER_UNDER' ? 'active' : ''} onClick={() => setScanMode('OVER_UNDER')}>OVER / UNDER</button><button className={scanMode === 'EVEN_ODD' ? 'active' : ''} onClick={() => setScanMode('EVEN_ODD')}>EVEN / ODD</button></div><div className='fresh-risk-inputs'><label>TAKE PROFIT<input type='number' min='0.01' value={risk.takeProfit} onChange={e => setRisk(v => ({ ...v, takeProfit: e.target.value }))}/></label><label>STOP LOSS<input type='number' min='0.01' value={risk.stopLoss} onChange={e => setRisk(v => ({ ...v, stopLoss: e.target.value }))}/></label></div><div className='fresh-scan-rules'>{scanMode === 'OVER_UNDER' ? 'OVER 2: digits 0–2 <10%, digits 7–9 >10.5%; second-highest digit from 3–8 is the trigger. Recovery OVER 3. UNDER 7 recovery UNDER 6.' : 'EVEN: entry trigger is the lowest-percentage ODD digit. ODD: entry trigger is the lowest-percentage EVEN digit. Opposite parity high percentage must be at least 11.5%.'}</div><div className='fresh-scanner-list'>{scanRows.map(row => { const strategy = scanMode === 'OVER_UNDER' ? (row.over ? 'OVER 2' : row.under ? 'UNDER 7' : '') : (row.even ? 'EVEN' : row.odd ? 'ODD' : ''); const entry = scanMode === 'OVER_UNDER' ? row.middle?.digit : row.even ? row.lowOdd.digit : row.lowEven.digit; return <div className='fresh-scan-row' key={row.symbol}><div className='fresh-scan-row-head'><span>{row.name}</span><b>{row.samples}/1000 TICKS {row.ready ? '· MATCH' : ''}</b></div><div className='fresh-progress'><i style={{ width: (row.samples / 10) + '%' }}/></div><div className='fresh-digit-bars'>{row.p.map((pct, digit) => <div key={digit}><small>{digit}</small><i><b style={{ height: Math.max(2, Math.min(100, pct * 5)) + '%' }}/></i><em>{pct.toFixed(1)}%</em></div>)}</div>{row.ready && <button className='fresh-load-signal' onClick={() => { window.dispatchEvent(new CustomEvent('simbavii:load-ai-signal', { detail: { symbol: row.symbol, strategy, entryDigit: entry, takeProfit: risk.takeProfit, stopLoss: risk.stopLoss, martingale: false } })); chooseTab('Bot Builder'); }}>{'LOAD TO BOT BUILDER · ' + strategy + ' · ENTRY ' + entry}</button>}</div>; })}</div><div className='fresh-scan-footnote'>Martingale: OFF. Trade execution remains manual in native Deriv Bot Builder until the XML generator is validated.</div></section> :
                tab === 'Free Bots' ? <section className='fresh-tool-panel'><small>BOT LIBRARY</small><h2>Free Bots</h2><p>A new library for downloadable Deriv Blockly strategies. XML files will be added only after validation against the native Deriv Bot Builder.</p><div className='fresh-empty'>Your new Free Bots library is being prepared.</div></section> :
                tab === 'Manual Trading' || tab === 'Bulk Trade' ? <section className='fresh-tool-panel'><small>DERIV CONTRACT WORKSPACE</small><h2>{tab}</h2><p>This new workspace will use your connected Deriv account and authenticated WebSocket session. Trade execution controls are being rebuilt and are not enabled yet.</p><div className='fresh-contract-tags'><span>Even</span><span>Odd</span><span>Over / Under</span><span>Matches</span><span>Differs</span></div><div className='fresh-empty'>Live order placement will be enabled after contract validation and testing.</div></section> :
                tab === 'Charts' ? <section className='fresh-tool-panel'><small>MARKET VISUALIZATION</small><h2>Charts</h2><p>Live quote cards are connected to the Deriv WebSocket feed. The chart workspace is being rebuilt in this new layout.</p><div className='fresh-market-grid'>{quoteList.slice(0, 8).map(q => <div key={q.symbol}><span>{q.name}</span><strong>{q.quote.toFixed(q.pipSize)}</strong><small>LIVE QUOTE</small></div>)}</div></section> :
                <section className='fresh-tool-panel'><small>LEARN THE WORKSPACE</small><h2>Tutorials</h2><p>Step-by-step guides for Synthetic Indices, Blockly bots, analysis and risk controls will live here.</p><div className='fresh-empty'>New tutorials are being prepared.</div></section>}
            </section>
        </main>
    );
});
export default FreshTradingWorkspace;
