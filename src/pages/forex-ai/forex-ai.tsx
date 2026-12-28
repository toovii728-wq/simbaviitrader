import React from 'react';
import './forex-ai.scss';

const configuredMarkets = ['EURUSD', 'GBPUSD', 'USDJPY', 'XAUUSD'];

const ForexAI = () => {
    return (
        <section className='forex-ai'>
            <div className='forex-ai__heading'>
                <div>
                    <span className='forex-ai__eyebrow'>MYG TRADING TOOLS</span>
                    <h1>Forex AI</h1>
                    <p>Deriv MT5 Demo market analysis workspace.</p>
                </div>
                <span className='forex-ai__status forex-ai__status--offline'><i />Secure bridge not connected</span>
            </div>

            <div className='forex-ai__notice'>
                <strong>Demo mode only — no orders are sent</strong>
                <span>The signal engine is read-only. BUY, SELL and WAIT analysis will appear here after the secure MT5 connection is configured and tested.</span>
            </div>

            <div className='forex-ai__metrics'>
                <article><span>Broker</span><strong>Deriv MT5</strong><small>Deriv-Demo selected</small></article>
                <article><span>Demo balance target</span><strong>USD 1,000</strong><small>Initial test balance</small></article>
                <article><span>Risk target</span><strong>1.00%</strong><small>About USD 10 at the stop-loss</small></article>
                <article><span>Analysis timeframes</span><strong>M15 + H1</strong><small>M15 entry, H1 trend filter</small></article>
            </div>

            <div className='forex-ai__grid'>
                <article className='forex-ai__panel'>
                    <div className='forex-ai__panel-head'>
                        <div><span className='forex-ai__eyebrow'>CONNECTION</span><h2>Deriv MT5 bridge</h2></div>
                        <span className='forex-ai__dot forex-ai__dot--offline' />
                    </div>
                    <p className='forex-ai__muted'>Waiting for a secure server-side connection. The website will not connect directly to the MT5 agent or expose its private API key in your phone browser.</p>
                    <div className='forex-ai__locked'>Connection check is locked until the authenticated server endpoint is installed.</div>
                    <p className='forex-ai__hint'>Keep your MT5 password and bridge API key on the Windows MT5 computer only. Do not send either one in this chat or enter them on this page.</p>
                </article>

                <article className='forex-ai__panel'>
                    <span className='forex-ai__eyebrow'>MARKET WATCH</span>
                    <h2>Markets selected for analysis</h2>
                    <div className='forex-ai__symbols'>
                        {configuredMarkets.map(symbol => <span key={symbol}>{symbol}</span>)}
                    </div>
                    <p className='forex-ai__hint'>These are the four instruments confirmed in your MT5 Market Watch. The bridge must verify their exact broker symbol names before analysis starts.</p>
                </article>
            </div>

            <article className='forex-ai__panel forex-ai__signal-panel'>
                <div className='forex-ai__panel-head'>
                    <div><span className='forex-ai__eyebrow'>LIVE ANALYSIS</span><h2>Signal board</h2></div>
                    <span className='forex-ai__muted'>Not connected</span>
                </div>
                <div className='forex-ai__signal-empty'>
                    <strong>WAITING FOR MT5 DATA</strong>
                    <span>No live BUY or SELL signal will be displayed until completed M15 and H1 candles are received from your Deriv Demo terminal.</span>
                </div>
                <p className='forex-ai__hint'>The current strategy uses H1 EMA 20/50 for trend confirmation and M15 EMA 20/50, RSI 14 and ATR 14 for entry filtering and reference stop-loss / take-profit levels. It is a rules-based technical engine, not a self-learning AI model.</p>
            </article>

            <article className='forex-ai__panel forex-ai__roadmap'>
                <div className='forex-ai__panel-head'>
                    <div><span className='forex-ai__eyebrow'>BUILD STATUS</span><h2>Demo rollout</h2></div>
                    <span className='forex-ai__muted'>Analysis only</span>
                </div>
                {[
                    ['Forex AI tab', 'Added to MyG navigation', true],
                    ['M15/H1 signal engine', 'Added to the MT5 bridge branch; broker testing pending', true],
                    ['Secure dashboard connection', 'Server-side authentication and proxy still required', false],
                    ['Live demo signal validation', 'Check exact symbols and compare signals with MT5 charts', false],
                    ['Order execution', 'Disabled; no trades can be opened or closed by this build', false],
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
