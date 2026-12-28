import React, { useCallback, useEffect, useState } from 'react';
import './forex-ai.scss';

const configuredMarkets = ['EURUSD', 'GBPUSD', 'USDJPY', 'XAUUSD'];

type BridgeStatus = {
    connected: boolean;
    mode?: string;
    server?: string | null;
    currency?: string | null;
    symbols?: string[];
    error?: string;
};

type SignalResult = {
    symbol: string;
    signal: 'BUY' | 'SELL' | 'WAIT';
    entry?: number;
    stop_loss?: number | null;
    take_profit?: number | null;
    rsi_14?: number;
    h1_trend?: string;
    reason?: string;
    error?: string;
    execution_enabled?: boolean;
};

const ForexAI = () => {
    const [bridge, setBridge] = useState<BridgeStatus>({ connected: false, error: 'Checking secure MT5 connection…' });
    const [signals, setSignals] = useState<SignalResult[]>([]);
    const [busy, setBusy] = useState(false);
    const busyRef = React.useRef(false);
    const [lastScan, setLastScan] = useState<string | null>(null);

    const checkBridge = useCallback(async () => {
        try {
            const response = await fetch('/api/forex-ai/status', { headers: { Accept: 'application/json' }, cache: 'no-store' });
            const data = await response.json();
            setBridge(data);
        } catch {
            setBridge({ connected: false, error: 'Cannot reach the Forex AI server endpoint.' });
        }
    }, []);

    useEffect(() => {
        let active = true;
        const refresh = async () => {
            try {
                const response = await fetch('/api/forex-ai/status', { headers: { Accept: 'application/json' }, cache: 'no-store' });
                const data = await response.json();
                if (active) setBridge(data);
            } catch {
                if (active) setBridge({ connected: false, error: 'Cannot reach the Forex AI server endpoint.' });
            }
        };
        refresh();
        const interval = window.setInterval(refresh, 30000);
        return () => { active = false; window.clearInterval(interval); };
    }, []);

    const scanMarkets = useCallback(async () => {
        if (busyRef.current || !bridge.connected) return;
        busyRef.current = true;
        setBusy(true);
        try {
            const results: SignalResult[] = [];
            for (const market of configuredMarkets) {
                try {
                    const response = await fetch(`/api/forex-ai/analyse/${market}`, {
                        headers: { Accept: 'application/json' },
                        cache: 'no-store',
                    });
                    const data = await response.json();
                    results.push(response.ok ? data : { symbol: market, signal: 'WAIT', error: data.error ?? 'Analysis unavailable.' });
                } catch {
                    results.push({ symbol: market, signal: 'WAIT', error: 'Could not retrieve market data.' });
                }
            }
            setSignals(results);
            setLastScan(new Date().toLocaleString());
        } finally {
            busyRef.current = false;
            setBusy(false);
            await checkBridge();
        }
    }, [bridge.connected, checkBridge]);

    useEffect(() => {
        if (!bridge.connected) return;
        scanMarkets();
        const interval = window.setInterval(scanMarkets, 60000);
        return () => window.clearInterval(interval);
    }, [bridge.connected, scanMarkets]);

    const signalClass = (signal?: string) => signal === 'BUY' ? 'forex-ai__signal--buy' : signal === 'SELL' ? 'forex-ai__signal--sell' : 'forex-ai__signal--wait';

    return (
        <section className='forex-ai'>
            <div className='forex-ai__heading'>
                <div>
                    <span className='forex-ai__eyebrow'>MYG TRADING TOOLS</span>
                    <h1>Forex AI</h1>
                    <p>Deriv MT5 Demo market analysis workspace.</p>
                </div>
                <span className={`forex-ai__status ${bridge.connected ? 'forex-ai__status--connected' : 'forex-ai__status--offline'}`}>
                    <i />{bridge.connected ? 'MT5 Demo connected' : 'MT5 bridge offline'}
                </span>
            </div>

            <div className='forex-ai__notice'>
                <strong>DEMO ANALYSIS ONLY — AUTOMATIC TRADING IS DISABLED</strong>
                <span>The scanner reads completed M15 candles and confirms direction with H1. It cannot open, modify or close orders.</span>
            </div>

            <div className='forex-ai__metrics'>
                <article><span>Broker</span><strong>Deriv MT5</strong><small>{bridge.server || 'Deriv-Demo target'}</small></article>
                <article><span>Demo balance target</span><strong>USD 1,000</strong><small>Initial test configuration</small></article>
                <article><span>Risk target</span><strong>1.00%</strong><small>Risk sizing is not yet applied to orders</small></article>
                <article><span>Analysis timeframes</span><strong>M15 + H1</strong><small>M15 entry, H1 trend confirmation</small></article>
            </div>

            <div className='forex-ai__grid'>
                <article className='forex-ai__panel'>
                    <div className='forex-ai__panel-head'>
                        <div><span className='forex-ai__eyebrow'>CONNECTION</span><h2>Deriv MT5 bridge</h2></div>
                        <span className={`forex-ai__dot ${bridge.connected ? 'forex-ai__dot--connected' : 'forex-ai__dot--offline'}`} />
                    </div>
                    <p className='forex-ai__muted'>{bridge.connected ? 'Secure server-side connection is responding.' : bridge.error || 'Waiting for secure bridge configuration.'}</p>
                    {bridge.connected && (
                        <div className='forex-ai__account'>
                            <div><dt>MT5 server</dt><dd>{bridge.server || 'Connected'}</dd></div>
                            <div><dt>Account currency</dt><dd>{bridge.currency || '—'}</dd></div>
                            <div><dt>Bridge mode</dt><dd>Read-only</dd></div>
                            <div><dt>Markets visible</dt><dd>{bridge.symbols?.length ?? 0}</dd></div>
                        </div>
                    )}
                    <p className='forex-ai__hint'>The browser never receives the private MT5 bridge key or MT5 password. Keep both only on the secured Windows MT5 host.</p>
                </article>

                <article className='forex-ai__panel'>
                    <span className='forex-ai__eyebrow'>MARKET WATCH</span>
                    <h2>Markets in the scanner</h2>
                    <div className='forex-ai__symbols'>
                        {configuredMarkets.map(symbol => <span key={symbol}>{symbol}</span>)}
                    </div>
                    <p className='forex-ai__hint'>The server checks the exact visible broker symbol before analysing it, including any suffix. Ambiguous symbol matches are rejected safely.</p>
                    <button className='forex-ai__button' type='button' onClick={scanMarkets} disabled={!bridge.connected || busy}>
                        {busy ? 'Scanning markets…' : 'Scan all 4 markets'}
                    </button>
                </article>
            </div>

            <article className='forex-ai__panel forex-ai__signal-panel'>
                <div className='forex-ai__panel-head'>
                    <div><span className='forex-ai__eyebrow'>M15 ENTRY / H1 TREND</span><h2>Market signal board</h2></div>
                    <span className='forex-ai__muted'>{lastScan ? `Last scan: ${lastScan}` : 'Not scanned yet'}</span>
                </div>
                {signals.length === 0 ? (
                    <div className='forex-ai__signal-empty'>
                        <strong>{bridge.connected ? 'READY TO SCAN' : 'WAITING FOR MT5 DATA'}</strong>
                        <span>{bridge.connected ? 'Press Scan all 4 markets to calculate the current Demo signals.' : 'Signals will appear after the secure MT5 bridge and Demo terminal are connected.'}</span>
                    </div>
                ) : (
                    <div className='forex-ai__results'>
                        {signals.map(item => (
                            <div className='forex-ai__result' key={item.symbol}>
                                <div className='forex-ai__result-top'>
                                    <strong>{item.symbol}</strong>
                                    <span className={`forex-ai__signal ${signalClass(item.signal)}`}>{item.error ? 'WAIT' : item.signal}</span>
                                </div>
                                {item.error ? <p className='forex-ai__hint'>{item.error}</p> : (
                                    <>
                                        <div className='forex-ai__result-levels'>
                                            <span>H1 trend: <b>{item.h1_trend ?? '—'}</b></span>
                                            <span>RSI 14: <b>{item.rsi_14 ?? '—'}</b></span>
                                            <span>Entry ref: <b>{item.entry ?? '—'}</b></span>
                                            <span>Stop loss: <b>{item.stop_loss ?? '—'}</b></span>
                                            <span>Take profit: <b>{item.take_profit ?? '—'}</b></span>
                                        </div>
                                        <p className='forex-ai__hint'>{item.reason}</p>
                                    </>
                                )}
                            </div>
                        ))}
                    </div>
                )}
                <p className='forex-ai__hint'>Rules-based technical analysis: H1 EMA 20/50 trend filter; M15 EMA 20/50, RSI 14 and ATR 14. Only completed candles are used. This is not a trained or self-learning AI model.</p>
            </article>

            <article className='forex-ai__panel forex-ai__roadmap'>
                <div className='forex-ai__panel-head'>
                    <div><span className='forex-ai__eyebrow'>SAFETY</span><h2>Trading controls</h2></div>
                    <span className='forex-ai__muted'>Demo / read-only</span>
                </div>
                {[
                    ['Separate Forex AI tab', 'Added without replacing existing MyG or Deriv tabs', true],
                    ['M15/H1 signal engine', 'BUY / SELL / WAIT technical rules added', true],
                    ['Server-side bridge proxy', 'Private key stays on server; HTTPS bridge required', true],
                    ['MT5 status protection', 'Status and analysis endpoints require the private agent key', true],
                    ['Broker Demo validation', 'Requires the Windows MT5 terminal and live candle checks', false],
                    ['1% lot sizing and order execution', 'Not implemented; all order execution remains disabled', false],
                ].map(([title, detail, done]: any) => (
                    <div className='forex-ai__roadmap-row' key={title}>
                        <span className={done ? 'forex-ai__check forex-ai__check--done' : 'forex-ai__check'}>{done ? '✓' : '•'}</span>
                        <div><strong>{title}</strong><small>{detail}</small></div>
                    </div>
                ))}
            </article>
        </section>
    );
};

export default ForexAI;
