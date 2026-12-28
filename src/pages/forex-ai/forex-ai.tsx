import React, { useState } from 'react';
import './forex-ai.scss';

type ConnectionState = 'unknown' | 'checking' | 'connected' | 'offline';

const ForexAI = () => {
    const [connection, setConnection] = useState<ConnectionState>('unknown');
    const [message, setMessage] = useState('MT5 agent has not been checked yet.');
    const [account, setAccount] = useState<any>(null);
    const [symbols, setSymbols] = useState<string[]>([]);

    const checkConnection = async () => {
        const baseUrl = process.env.NEXT_PUBLIC_MT5_AGENT_URL;
        if (!baseUrl) {
            setConnection('offline');
            setMessage('MT5 agent URL is not configured. Deploy the Windows VPS agent first.');
            return;
        }
        setConnection('checking');
        setMessage('Checking the secure MT5 agent connection…');
        try {
            const response = await fetch(`${baseUrl.replace(/\/$/, '')}/mt5/status`, { headers: { Accept: 'application/json' } });
            if (!response.ok) throw new Error(`Agent returned HTTP ${response.status}`);
            const data = await response.json();
            setAccount(data.account ?? null);
            setSymbols(Array.isArray(data.symbols) ? data.symbols : []);
            setConnection(data.connected ? 'connected' : 'offline');
            setMessage(data.message ?? (data.connected ? 'MT5 terminal connected.' : 'MT5 terminal is not connected.'));
        } catch (error) {
            setConnection('offline');
            setMessage(error instanceof Error ? error.message : 'Unable to reach MT5 agent.');
        }
    };
    return (
        <section className='forex-ai'>
            <div className='forex-ai__heading'>
                <div><span className='forex-ai__eyebrow'>MYG TRADING TOOLS</span><h1>Forex AI</h1><p>Autonomous trading workspace for Deriv MT5 Demo.</p></div>
                <span className={`forex-ai__status forex-ai__status--${connection}`}><i />{connection === 'connected' ? 'MT5 Connected' : connection === 'checking' ? 'Checking…' : 'Not Connected'}</span>
            </div>
            <div className='forex-ai__notice'><strong>Demo mode only</strong><span>Trading is locked until the Windows MT5 agent is installed, connected and validated. This dashboard does not send orders yet.</span></div>
            <div className='forex-ai__metrics'>
                <article><span>Broker</span><strong>Deriv MT5</strong><small>Demo account</small></article>
                <article><span>Markets</span><strong>Forex + Gold</strong><small>Broker symbols detected after connection</small></article>
                <article><span>Risk per trade</span><strong>1.00%</strong><small>Planned risk setting</small></article>
                <article><span>AI mode</span><strong>Autonomous</strong><small>Execution not enabled</small></article>
            </div>
            <div className='forex-ai__grid'>
                <article className='forex-ai__panel'>
                    <div className='forex-ai__panel-head'><div><span className='forex-ai__eyebrow'>CONNECTION</span><h2>Deriv MT5 bridge</h2></div><span className={`forex-ai__dot forex-ai__dot--${connection}`} /></div>
                    <p className='forex-ai__muted'>{message}</p>
                    <button className='forex-ai__button' onClick={checkConnection} disabled={connection === 'checking'}>{connection === 'checking' ? 'Checking connection…' : 'Check MT5 connection'}</button>
                    <p className='forex-ai__hint'>The bridge runs on your Windows VPS. Keep MT5 credentials on the VPS only; never enter them in this website.</p>
                    {account && <dl className='forex-ai__account'>
                        <div><dt>Login</dt><dd>{account.login ?? '—'}</dd></div><div><dt>Server</dt><dd>{account.server ?? '—'}</dd></div>
                        <div><dt>Currency</dt><dd>{account.currency ?? '—'}</dd></div><div><dt>Balance</dt><dd>{account.balance ?? '—'}</dd></div>
                        <div><dt>Equity</dt><dd>{account.equity ?? '—'}</dd></div>
                    </dl>}
                </article>
                <article className='forex-ai__panel'>
                    <span className='forex-ai__eyebrow'>MARKET WATCH</span><h2>Available instruments</h2>
                    {symbols.length ? <div className='forex-ai__symbols'>{symbols.map(symbol => <span key={symbol}>{symbol}</span>)}</div> : <p className='forex-ai__muted'>Symbols appear after the MT5 bridge connects and reads Market Watch.</p>}
                    <div className='forex-ai__chips'><span>Forex</span><span>Gold (XAUUSD)</span></div>
                </article>
            </div>
            <article className='forex-ai__panel forex-ai__roadmap'>
                <div className='forex-ai__panel-head'><div><span className='forex-ai__eyebrow'>BUILD STATUS</span><h2>Autonomous engine rollout</h2></div><span className='forex-ai__muted'>Read-only connection phase</span></div>
                {[
                    ['Forex AI tab', 'Added to MyG navigation', true],
                    ['Windows VPS + MT5 bridge', 'Next: deploy and connect demo terminal', false],
                    ['Account and symbol reader', 'Read-only validation before trading', false],
                    ['AI signal and risk engine', 'Backtest and demo validation required', false],
                    ['Order execution and auto-close', 'Disabled until safety tests pass', false],
                ].map(([title, detail, done]: any) => <div className='forex-ai__roadmap-row' key={title}>
                    <span className={done ? 'forex-ai__check forex-ai__check--done' : 'forex-ai__check'}>{done ? '✓' : '•'}</span><div><strong>{title}</strong><small>{detail}</small></div>
                </div>)}
            </article>
        </section>
    );
};
export default ForexAI;
