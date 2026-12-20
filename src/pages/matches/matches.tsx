import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { observer } from 'mobx-react-lite';
import { api_base } from '@/external/bot-skeleton';
import { getExistingDerivTicks, subscribeToExistingDerivTicks } from '@/adapters/smartcharts-champion/transport';
import { CONNECTION_STATUS } from '@/external/bot-skeleton/services/api/observables/connection-status-stream';
import { useApiBase } from '@/hooks/useApiBase';
import './matches.scss';

type Market = { symbol: string; display_name: string; pip_size?: number };
type TickPoint = { quote: number; digit: number; epoch: number };

const getLastDigit = (quote: number, pipSize: number) => {
    const decimals = Math.max(0, Math.min(8, Number.isInteger(pipSize) ? pipSize : 2));
    const formatted = quote.toFixed(decimals);
    return Number(formatted.replace('.', '').slice(-1));
};

const Matches = observer(() => {
    const { connectionStatus } = useApiBase();
    const [markets, setMarkets] = useState<Market[]>([]);
    const [symbol, setSymbol] = useState('R_100');
    const [ticks, setTicks] = useState<TickPoint[]>([]);
    const [status, setStatus] = useState('Connecting to Deriv…');
    const [error, setError] = useState('');
    const [limit, setLimit] = useState(100);
    const [isLive, setIsLive] = useState(false);

    const loadMarkets = useCallback(async () => {
        try {
            const active = await api_base.getActiveSymbols();
            const list = (Array.isArray(active) ? active : [])
                .filter((item: any) => {
                    const name = [item.display_name, item.symbol_display_name, item.market_display_name].filter(Boolean).join(' ');
                    const code = item.underlying_symbol || item.symbol || '';
                    return /volatility|boom|crash|step/i.test(name) || /^(R_|1HZ)/.test(code);
                })
                .map((item: any) => ({
                    symbol: item.underlying_symbol || item.symbol,
                    display_name: item.display_name || item.symbol_display_name || item.underlying_symbol_display_name || item.symbol,
                    pip_size: Number(item.pip || item.pip_size) || undefined,
                }))
                .filter((item: Market) => Boolean(item.symbol));
            setMarkets(list);
            if (list.length && !list.some(item => item.symbol === symbol)) {
                setSymbol(list.find(item => item.symbol === 'R_100')?.symbol || list[0].symbol);
            }
        } catch (e) {
            setError(e instanceof Error ? e.message : 'Could not load Deriv markets.');
        }
    }, [symbol]);

    useEffect(() => {
        if (connectionStatus === CONNECTION_STATUS.OPENED && api_base.api) {
            setStatus('Deriv connected · loading markets');
            void loadMarkets();
        } else {
            setIsLive(false);
            setStatus('Waiting for Deriv connection');
        }
    }, [connectionStatus, loadMarkets]);

    useEffect(() => {
        if (connectionStatus !== CONNECTION_STATUS.OPENED || !symbol) return;
        setError('');
        setStatus('Reading the existing Deriv chart tick stream…');
        setIsLive(false);

        // Seed from the shared buffer populated by the already-running SmartChart
        // subscription, then follow that exact stream. No ticks request is sent here.
        const marketPipSize = markets.find(item => item.symbol === symbol)?.pip_size;
        const toPoint = (tick: { quote: number; epoch: number; pip_size?: number }): TickPoint => ({
            quote: tick.quote,
            digit: getLastDigit(tick.quote, Number(tick.pip_size || marketPipSize)),
            epoch: tick.epoch,
        });
        const existing = getExistingDerivTicks(symbol);
        setTicks(existing.slice(-1000).map(toPoint));
        if (existing.length) {
            setIsLive(true);
            setStatus('LIVE · using the existing Deriv chart stream');
        }

        const unsubscribe = subscribeToExistingDerivTicks(symbol, tick => {
            setTicks(previous => [...previous.slice(-999), toPoint(tick)]);
            setIsLive(true);
            setStatus('LIVE · using the existing Deriv chart stream');
        });
        return () => unsubscribe();
    }, [connectionStatus, symbol, markets]);

    const analysisTicks = useMemo(() => ticks.slice(-limit), [ticks, limit]);
    const counts = useMemo(() => Array.from({ length: 10 }, (_, digit) => analysisTicks.filter(t => t.digit === digit).length), [analysisTicks]);
    const prediction = useMemo(() => {
        if (analysisTicks.length < 20) return null;
        const max = Math.max(...counts);
        const leaders = counts.map((count, digit) => ({ digit, count })).filter(item => item.count === max);
        const last = analysisTicks[analysisTicks.length - 1]?.digit;
        const chosen = leaders.length === 1 ? leaders[0] : leaders.find(item => item.digit !== last) || leaders[0];
        return { digit: chosen.digit, count: chosen.count, confidence: (chosen.count / analysisTicks.length) * 100 };
    }, [counts, analysisTicks]);

    const selectedName = markets.find(item => item.symbol === symbol)?.display_name || symbol;
    return (
        <section className='matches-page'>
            <header className='matches-page__header'>
                <div>
                    <h2>Matches Prediction</h2>
                    <p>Live digit analysis powered by the Deriv tick stream.</p>
                </div>
                <span className='matches-page__mode'>MANUAL MODE</span>
            </header>
            <div className='matches-page__toolbar'>
                <label>Deriv market
                    <select value={symbol} onChange={event => setSymbol(event.target.value)} disabled={!markets.length}>
                        {markets.map(item => <option key={item.symbol} value={item.symbol}>{item.display_name} · {item.symbol}</option>)}
                    </select>
                </label>
                <label>Analysis sample
                    <select value={limit} onChange={event => setLimit(Number(event.target.value))}>
                        <option value={50}>Last 50 ticks</option>
                        <option value={100}>Last 100 ticks</option>
                        <option value={200}>Last 200 ticks</option>
                        <option value={500}>Last 500 ticks</option>
                        <option value={1000}>Last 1000 ticks</option>
                    </select>
                </label>
                <div className={isLive ? 'matches-page__connection is-live' : 'matches-page__connection'}><i />{status}</div>
            </div>
            {error && <p className='matches-page__error'>{error}</p>}
            <div className='matches-page__grid'>
                <article className='matches-page__panel matches-page__prediction'>
                    <span className='matches-page__eyebrow'>MATCHES · NEXT DIGIT ESTIMATE</span>
                    {prediction ? <><strong>{prediction.digit}</strong><p>Most frequent digit in the latest {analysisTicks.length} received ticks.</p><div className='matches-page__meter'><span style={{ width: prediction.confidence + '%' }} /></div><small>Historical frequency: {prediction.confidence.toFixed(1)}% · Not a guaranteed probability</small></> : <><strong>—</strong><p>Waiting for at least 20 live ticks to calculate a signal.</p></>}
                </article>
                <article className='matches-page__panel'>
                    <span className='matches-page__eyebrow'>LIVE MARKET</span>
                    <h3>{selectedName}</h3>
                    <strong className='matches-page__quote'>{analysisTicks.length ? analysisTicks[analysisTicks.length - 1].quote : '—'}</strong>
                    <p>Latest last digit: <b>{analysisTicks.length ? analysisTicks[analysisTicks.length - 1].digit : '—'}</b></p>
                    <p>Ticks in shared stream: <b>{analysisTicks.length} / {limit}</b></p>
                </article>
            </div>
            <article className='matches-page__panel matches-page__distribution'>
                <div className='matches-page__section-heading'><h3>Digit frequency</h3><span>{analysisTicks.length} ticks from the existing stream</span></div>
                <div className='matches-page__digits'>
                    {counts.map((count, digit) => <div className='matches-page__digit' key={digit}><b>{digit}</b><div className='matches-page__bar'><span style={{ height: (analysisTicks.length ? Math.max(3, count / analysisTicks.length * 100) : 0) + '%' }} /></div><small>{count}</small></div>)}
                </div>
            </article>
            <article className='matches-page__panel'>
                <div className='matches-page__section-heading'><h3>Recent Deriv ticks</h3><span>Newest first · existing Deriv chart stream</span></div>
                <div className='matches-page__history'>
                    {[...analysisTicks].reverse().slice(0, 20).map((tick, index) => <div key={tick.epoch + '-' + index}><span>{new Date(tick.epoch * 1000).toLocaleTimeString()}</span><b>{tick.quote}</b><strong>{tick.digit}</strong></div>)}
                    {!ticks.length && <p>Waiting for the existing Deriv chart stream for this market. Open the chart or select its active market.</p>}
                </div>
            </article>
            <p className='matches-page__notice'>This reads the existing SmartChart Deriv tick stream only. Matches does not start a second tick subscription or reset the Deriv stream. Frequency is research context, not a guaranteed forecast. No trades are placed automatically.</p>
        </section>
    );
});

export default Matches;
