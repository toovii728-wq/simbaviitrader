import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { observer } from 'mobx-react-lite';
import { api_base } from '@/external/bot-skeleton';
import { CONNECTION_STATUS } from '@/external/bot-skeleton/services/api/observables/connection-status-stream';
import { useApiBase } from '@/hooks/useApiBase';
import './live-analysis.scss';

type Market = { symbol: string; display_name: string; pip_size?: number };
type TickPoint = { quote: number; digit: number; epoch: number };

const getLastDigit = (quote: number, pipSize: number) => {
    const decimals = Math.max(0, Math.min(8, Number.isInteger(pipSize) ? pipSize : 2));
    return Number(quote.toFixed(decimals).replace('.', '').slice(-1));
};

const LiveAnalysis = observer(() => {
    const { connectionStatus } = useApiBase();
    const [markets, setMarkets] = useState<Market[]>([]);
    const [symbol, setSymbol] = useState('R_100');
    const [ticks, setTicks] = useState<TickPoint[]>([]);
    const [limit, setLimit] = useState(1000);
    const [status, setStatus] = useState('Waiting for Deriv connection');
    const [isLive, setIsLive] = useState(false);

    const loadMarkets = useCallback(async () => {
        try {
            const active = await api_base.getActiveSymbols();
            const list = (Array.isArray(active) ? active : [])
                .filter((item: any) => {
                    const name = [item.display_name, item.symbol_display_name, item.market_display_name].filter(Boolean).join(' ');
                    const code = item.underlying_symbol || item.symbol || '';
                    return /volatility/i.test(name) || /^(R_|1HZ)/.test(code);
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
        } catch {
            setStatus('Could not load Deriv markets');
        }
    }, [symbol]);

    useEffect(() => {
        if (connectionStatus === CONNECTION_STATUS.OPENED && api_base.api) {
            setStatus('Deriv connected · selecting market');
            void loadMarkets();
        } else {
            setIsLive(false);
            setStatus('Waiting for Deriv connection');
        }
    }, [connectionStatus, loadMarkets]);

    useEffect(() => {
        if (connectionStatus !== CONNECTION_STATUS.OPENED || !symbol) return;
        setStatus('Connecting to Deriv live ticks…');
        setIsLive(false);
        setTicks([]);
        const pipSize = markets.find(item => item.symbol === symbol)?.pip_size;
        const api = api_base.api;
        if (!api) {
            setStatus('Deriv WebSocket is not available');
            return;
        }

        let disposed = false;
        let subscriptionId: string | undefined;
        const requestId = Date.now();
        const toPoint = (tick: { quote: number; epoch: number; pip_size?: number }): TickPoint => ({
            quote: Number(tick.quote),
            digit: getLastDigit(Number(tick.quote), Number(tick.pip_size || pipSize || 2)),
            epoch: Number(tick.epoch),
        });

        const onMessageSubscription = api.onMessage().subscribe((message: any) => {
            const data = message?.data ?? message;
            if (disposed || !data || data.error) {
                if (!disposed && data?.error && data?.req_id === requestId) {
                    setIsLive(false);
                    setStatus(data.error.message || 'Deriv tick request failed');
                }
                return;
            }

            // The initial ticks_history response seeds the rolling sample.
            if (data.req_id === requestId && data.history) {
                const history = data.history;
                if (Array.isArray(history.prices) && Array.isArray(history.times)) {
                    const points = history.prices.map((quote: number, index: number) => toPoint({
                        quote,
                        epoch: Number(history.times[index]),
                        pip_size: pipSize,
                    }));
                    setTicks(points.slice(-1000));
                }
                subscriptionId = data.subscription?.id;
                setIsLive(Boolean(subscriptionId));
                setStatus(subscriptionId ? 'LIVE · Deriv WebSocket' : 'History loaded · waiting for live subscription');
                return;
            }

            // Continue updating from the same Deriv subscription; do not wait for
            // chart activity or reset the sample when new ticks arrive.
            if (data.tick && subscriptionId && data.subscription?.id === subscriptionId) {
                setTicks(previous => [...previous.slice(-999), toPoint({
                    quote: Number(data.tick.quote),
                    epoch: Number(data.tick.epoch),
                    pip_size: Number(data.tick.pip_size || pipSize),
                })]);
                setIsLive(true);
                setStatus('LIVE · Deriv WebSocket');
            }
        });

        // Use the already-authenticated app WebSocket directly. No SmartChart
        // transport, chart mirror, or second WebSocket connection is involved.
        api.send({
            ticks_history: symbol,
            count: 1000,
            end: 'latest',
            style: 'ticks',
            subscribe: 1,
            req_id: requestId,
        });

        return () => {
            disposed = true;
            onMessageSubscription.unsubscribe();
            if (subscriptionId) api.send({ forget: subscriptionId });
        };
    }, [connectionStatus, symbol, markets]);
    const sample = useMemo(() => ticks.slice(-limit), [ticks, limit]);
    const counts = useMemo(() => Array.from({ length: 10 }, (_, digit) => sample.filter(tick => tick.digit === digit).length), [sample]);
    const percentages = counts.map(count => sample.length ? count / sample.length * 100 : 0);
    const last = sample[sample.length - 1];
    const selectedName = markets.find(item => item.symbol === symbol)?.display_name || symbol;
    const even = sample.filter(t => t.digit % 2 === 0).length;
    const rise = sample.filter((t, i) => i > 0 && t.quote > sample[i - 1].quote).length;
    const over4 = sample.filter(t => t.digit > 4).length;
    const bars = [
        { left: 'EVEN', leftValue: sample.length ? even / sample.length * 100 : 0, right: 'ODD', rightValue: sample.length ? (sample.length - even) / sample.length * 100 : 0 },
        { left: 'RISE', leftValue: sample.length > 1 ? rise / (sample.length - 1) * 100 : 0, right: 'FALL', rightValue: sample.length > 1 ? (sample.length - 1 - rise) / (sample.length - 1) * 100 : 0 },
        { left: 'OVER 4', leftValue: sample.length ? over4 / sample.length * 100 : 0, right: 'UNDER 5', rightValue: sample.length ? (sample.length - over4) / sample.length * 100 : 0 },
    ];

    return (
        <section className='live-analysis'>
            <header className='live-analysis__header'>
                <div><span>LIVE ANALYSIS</span><h2>Digit Distribution</h2></div>
                <div className='live-analysis__controls'>
                    <label>TICKS<select value={limit} onChange={event => setLimit(Number(event.target.value))}>
                        <option value={100}>100</option><option value={200}>200</option><option value={500}>500</option><option value={1000}>1000</option>
                    </select></label>
                </div>
            </header>
            <div className='live-analysis__market-row'>
                <label className='live-analysis__market'>SELECTED MARKET
                    <select value={symbol} onChange={event => setSymbol(event.target.value)} disabled={!markets.length}>
                        {markets.map(item => <option key={item.symbol} value={item.symbol}>{item.display_name} · {item.symbol}</option>)}
                    </select>
                    <small>{symbol}</small>
                </label>
                <div className='live-analysis__price'><span>CURRENT PRICE</span><strong>{last ? last.quote : '—'}</strong></div>
            </div>
            <div className='live-analysis__status'><i className={isLive ? 'is-live' : ''} />{status}</div>
            <div className='live-analysis__digits'>
                {percentages.map((percentage, digit) => {
                    const highest = percentage === Math.max(...percentages) && sample.length > 0;
                    const isLastDigit = last?.digit === digit;
                    return <div className={'live-analysis__digit' + (highest ? ' is-highest' : '') + (isLastDigit ? ' is-last-digit' : '')} key={digit}>
                        <b>{digit}</b><span>{percentage.toFixed(1)}%</span>{isLastDigit && <i className='live-analysis__pointer' />}
                    </div>;
                })}
            </div>
            <div className='live-analysis__recent'>
                {sample.slice(-10).map((tick, index) => <span key={tick.epoch + '-' + index}>{tick.digit}</span>)}
            </div>
            <div className='live-analysis__bars'>
                {bars.map(bar => <div className='live-analysis__bar-row' key={bar.left}>
                    <div><strong>{bar.left} {bar.leftValue.toFixed(1)}%</strong><strong>{bar.right} {bar.rightValue.toFixed(1)}%</strong></div>
                    <div className='live-analysis__track'><span style={{ width: bar.leftValue + '%' }} /></div>
                </div>)}
            </div>
            {!sample.length && <p className='live-analysis__empty'>Waiting for Deriv WebSocket history and live ticks for this selected market.</p>}
            <p className='live-analysis__note'>Percentages describe the selected sample of Deriv ticks. They are historical frequencies, not guaranteed predictions.</p>
        </section>
    );
});

export default LiveAnalysis;
