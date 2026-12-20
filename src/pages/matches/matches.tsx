import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { observer } from 'mobx-react-lite';
import { api_base } from '@/external/bot-skeleton';
import { CONNECTION_STATUS } from '@/external/bot-skeleton/services/api/observables/connection-status-stream';
import { useApiBase } from '@/hooks/useApiBase';
import './matches.scss';

type Market = { symbol: string; display_name: string };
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
    const [tickTotal, setTickTotal] = useState(0);
    const [isLive, setIsLive] = useState(false);
    const subscriptionId = useRef<string | number | undefined>(undefined);
    const limitRef = useRef(limit);
    limitRef.current = limit;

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
        const api = api_base.api;
        if (connectionStatus !== CONNECTION_STATUS.OPENED || !api || api.connection?.readyState !== 1 || !symbol) return;
        setTicks([]);
        setTickTotal(0);
        setError('');
        setStatus('Subscribing to live Deriv ticks…');
        let active = true;
        let reqId = Date.now();
        const sub = api.onMessage().subscribe((message: any) => {
            const data = message?.data ?? message;
            if (!active) return;
            if (data?.error && data?.req_id === reqId) {
                setError(data.error.message || 'Deriv tick subscription failed.');
                setStatus('Subscription error');
                setIsLive(false);
                return;
            }
            if (data?.req_id === reqId && data?.subscription?.id !== undefined) {
                subscriptionId.current = data.subscription.id;
            }
            const tick = data?.tick;
            if (!tick || tick.symbol !== symbol || !Number.isFinite(Number(tick.quote))) return;
            if (data?.subscription?.id !== undefined) subscriptionId.current = data.subscription.id;
            const quote = Number(tick.quote);
            const digit = getLastDigit(quote, Number(tick.pip_size));
            // Keep one continuous Deriv subscription. The selected analysis window must not
            // restart the stream or reset the incoming tick counter.
            setTicks(previous => [...previous.slice(-999), { quote, digit, epoch: Number(tick.epoch) || Date.now() / 1000 }]);
            setTickTotal(previous => previous + 1);
            setIsLive(true);
            setStatus('LIVE · receiving Deriv ticks');
        });
        api.send({ ticks: symbol, subscribe: 1, req_id: reqId });
        return () => {
            active = false;
            sub.unsubscribe();
            if (subscriptionId.current !== undefined) {
                try { api.send({ forget: subscriptionId.current }); } catch { /* connection may close during cleanup */ }
                subscriptionId.current = undefined;
            }
        };
    }, [connectionStatus, symbol]);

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
                    <p>Live ticks received: <b>{analysisTicks.length} / {limit} (total received: {tickTotal})</b></p>
                </article>
            </div>
            <article className='matches-page__panel matches-page__distribution'>
                <div className='matches-page__section-heading'><h3>Digit frequency</h3><span>{analysisTicks.length} selected · {tickTotal} total received</span></div>
                <div className='matches-page__digits'>
                    {counts.map((count, digit) => <div className='matches-page__digit' key={digit}><b>{digit}</b><div className='matches-page__bar'><span style={{ height: (ticks.length ? Math.max(3, count / ticks.length * 100) : 0) + '%' }} /></div><small>{count}</small></div>)}
                </div>
            </article>
            <article className='matches-page__panel'>
                <div className='matches-page__section-heading'><h3>Recent Deriv ticks</h3><span>Newest first · continuous Deriv stream</span></div>
                <div className='matches-page__history'>
                    {[...analysisTicks].reverse().slice(0, 20).map((tick, index) => <div key={tick.epoch + '-' + index}><span>{new Date(tick.epoch * 1000).toLocaleTimeString()}</span><b>{tick.quote}</b><strong>{tick.digit}</strong></div>)}
                    {!ticks.length && <p>Waiting for live ticks from Deriv…</p>}
                </div>
            </article>
            <p className='matches-page__notice'>This is a frequency-based research signal, not a reliable forecast. Digit frequencies do not guarantee the next tick. No trades are placed automatically.</p>
        </section>
    );
});

export default Matches;
