import React, { useCallback, useEffect, useRef, useState } from 'react';
import { observer } from 'mobx-react-lite';
import { api_base } from '@/external/bot-skeleton';
import { CONNECTION_STATUS } from '@/external/bot-skeleton/services/api/observables/connection-status-stream';
import { useApiBase } from '@/hooks/useApiBase';
import './viii.scss';

type Market = { symbol: string; display_name: string; pip_size: number };
type Side = 'over' | 'under';
type Recovery = { side: Side; step: number; amount: number };
let viiiRequestId = 920000;

const parsePatterns = (value: string): string[] =>
    value.split(',').map(item => item.trim()).filter(item => item.length > 0 && /^[0-9]+$/.test(item));
const matchesTail = (digits: string, patterns: string[]) => patterns.some(pattern => digits.endsWith(pattern));
const lastDigit = (quote: number, pipSize: number) => {
    const decimals = Math.max(0, Math.min(8, Number.isInteger(pipSize) ? pipSize : 2));
    return Number(quote.toFixed(decimals).replace('.', '').slice(-1)).toString();
};

const sendRequest = (payload: Record<string, unknown>, timeoutMs = 15000): Promise<any> =>
    new Promise((resolve, reject) => {
        const api = api_base.api;
        if (!api || api.connection?.readyState !== 1) {
            reject(new Error('Deriv WebSocket is not connected. Please reconnect your Deriv account.'));
            return;
        }
        const req_id = ++viiiRequestId;
        const subscription = api.onMessage().subscribe((message: any) => {
            const data = message?.data ?? message;
            if (data?.req_id !== req_id) return;
            subscription.unsubscribe();
            window.clearTimeout(timer);
            if (data.error) reject(new Error(data.error.message || 'Deriv request failed'));
            else resolve(data);
        });
        const timer = window.setTimeout(() => {
            subscription.unsubscribe();
            reject(new Error('Deriv request timed out. Check your connection and try again.'));
        }, timeoutMs);
        api.send({ ...payload, req_id });
    });

const waitForContract = (contractId: number): Promise<any> =>
    new Promise((resolve, reject) => {
        const api = api_base.api;
        if (!api) { reject(new Error('Deriv connection was lost.')); return; }
        const req_id = ++viiiRequestId;
        const subscription = api.onMessage().subscribe((message: any) => {
            const data = message?.data ?? message;
            if (data?.error && data?.req_id === req_id) {
                subscription.unsubscribe(); window.clearTimeout(timer);
                reject(new Error(data.error.message || 'Could not monitor contract.'));
                return;
            }
            const contract = data?.proposal_open_contract;
            if (Number(contract?.contract_id) !== Number(contractId)) return;
            if (contract.status && contract.status !== 'open') {
                subscription.unsubscribe(); window.clearTimeout(timer); resolve(contract);
            }
        });
        const timer = window.setTimeout(() => {
            subscription.unsubscribe();
            reject(new Error('Timed out waiting for contract settlement. Check Deriv statement before restarting.'));
        }, 120000);
        api.send({ proposal_open_contract: 1, contract_id: contractId, subscribe: 1, req_id });
    });

const Viii = observer(() => {
    const { connectionStatus } = useApiBase();
    const [markets, setMarkets] = useState<Market[]>([]);
    const [symbol, setSymbol] = useState('R_100');
    const [overPatterns, setOverPatterns] = useState('001, 010, 0021');
    const [underPatterns, setUnderPatterns] = useState('');
    const [stake, setStake] = useState('1');
    const [multiplier, setMultiplier] = useState('2');
    const [maxSteps, setMaxSteps] = useState('5');
    const [running, setRunning] = useState(false);
    const [status, setStatus] = useState('Waiting for Deriv connection');
    const [lastDigits, setLastDigits] = useState('');
    const [log, setLog] = useState<string[]>([]);
    const [busy, setBusy] = useState(false);
    const [recovery, setRecovery] = useState<Recovery | null>(null);
    const runningRef = useRef(false);
    const recoveryRef = useRef<Recovery | null>(null);
    const digitsRef = useRef('');
    const busyRef = useRef(false);
    const patternsRef = useRef({ over: overPatterns, under: underPatterns });
    const addLog = useCallback((line: string) => setLog(previous => [new Date().toLocaleTimeString() + ' · ' + line, ...previous].slice(0, 50)), []);

    useEffect(() => { recoveryRef.current = recovery; }, [recovery]);
    useEffect(() => { patternsRef.current = { over: overPatterns, under: underPatterns }; }, [overPatterns, underPatterns]);

    const loadMarkets = useCallback(async () => {
        try {
            const active = await api_base.getActiveSymbols();
            const list = (Array.isArray(active) ? active : []).filter((item: any) => {
                const name = [item.display_name, item.symbol_display_name, item.market_display_name].filter(Boolean).join(' ');
                const code = item.underlying_symbol || item.symbol || '';
                return /volatility/i.test(name) || /^(R_|1HZ)/.test(code);
            }).map((item: any) => ({
                symbol: item.symbol || item.underlying_symbol,
                display_name: item.display_name || item.symbol_display_name || item.underlying_symbol_display_name || item.symbol,
                pip_size: Number(item.pip || item.pip_size || api_base.pip_sizes?.[item.symbol || item.underlying_symbol] || 2),
            })).filter((item: Market) => Boolean(item.symbol));
            setMarkets(list);
            if (list.length && !list.some(item => item.symbol === symbol)) {
                setSymbol(list.find(item => item.symbol === 'R_100')?.symbol || list[0].symbol);
            }
            if (!list.length) setStatus('Deriv did not return any Volatility markets. Reconnect and refresh.');
        } catch (error) {
            setStatus(error instanceof Error ? error.message : 'Could not load Deriv markets');
        }
    }, [symbol]);

    useEffect(() => {
        if (connectionStatus === CONNECTION_STATUS.OPENED && api_base.api) {
            setStatus('Deriv connected · loading markets');
            void loadMarkets();
        } else {
            setStatus('Waiting for Deriv connection');
            runningRef.current = false;
            setRunning(false);
        }
    }, [connectionStatus, loadMarkets]);

    const executeTrade = useCallback(async (side: Side, isRecovery: boolean, amount: number, step: number) => {
        if (busyRef.current) return;
        busyRef.current = true; setBusy(true);
        const contractType = side === 'over' ? 'DIGITOVER' : 'DIGITUNDER';
        const barrier = side === 'over' ? (isRecovery ? '3' : '2') : (isRecovery ? '6' : '7');
        try {
            addLog('Requesting ' + side.toUpperCase() + ' ' + barrier + ' · ' + symbol + ' · stake  = await sendRequest({
                proposal: 1, amount, basis: 'stake', contract_type: contractType,
                currency: 'USD', duration: 1, duration_unit: 't', symbol, barrier,
            });
            const proposalId = proposalResponse?.proposal?.id;
            if (!proposalId) throw new Error('Deriv did not return a proposal ID');
            const buyResponse = await sendRequest({ buy: proposalId, price: amount });
            const contractId = Number(buyResponse?.buy?.contract_id);
            if (!contractId) throw new Error('Deriv did not confirm the purchase');
            addLog('Trade bought · #' + contractId + ' · waiting for result');
            const contract = await waitForContract(contractId);
            const profit = Number(contract.profit || 0);
            const won = profit > 0;
            addLog((won ? 'WIN' : 'LOSS') + ' · P/L $' + profit.toFixed(2));
            if (won) {
                setRecovery(null); recoveryRef.current = null;
                addLog('Recovery cleared · waiting for a fresh pattern');
            } else {
                const nextStep = isRecovery ? step + 1 : 1;
                const nextAmount = Number(stake) * Math.pow(Number(multiplier), nextStep);
                const next = { side, step: nextStep, amount: nextAmount };
                if (nextStep >= Number(maxSteps)) {
                    setRecovery(null); recoveryRef.current = null;
                    runningRef.current = false; setRunning(false);
                    addLog('Recovery limit reached. VIii stopped for safety.');
                } else {
                    setRecovery(next); recoveryRef.current = next;
                    addLog('Next recovery: ' + (side === 'over' ? 'OVER 3' : 'UNDER 6') + ' · step ' + nextStep + ' · stake $' + nextAmount.toFixed(2));
                }
            }
        } catch (error) {
            addLog('TRADE ERROR · ' + (error instanceof Error ? error.message : 'Unknown Deriv error'));
            runningRef.current = false; setRunning(false);
        } finally {
            busyRef.current = false; setBusy(false);
        }
    }, [symbol, stake, multiplier, maxSteps, addLog]);

    // Independent Deriv WebSocket tick subscription. This does not use SmartChart,
    // Chart state, chart subscriptions, or a second socket connection.
    useEffect(() => {
        if (connectionStatus !== CONNECTION_STATUS.OPENED || !symbol || !api_base.api) return;
        const api = api_base.api;
        let disposed = false;
        let subscriptionId: string | number | undefined;
        const reqId = ++viiiRequestId;
        const pip = markets.find(market => market.symbol === symbol)?.pip_size || 2;
        const listener = api.onMessage().subscribe((message: any) => {
            const data = message?.data ?? message;
            if (disposed || !data) return;
            if (data.error && data.req_id === reqId) {
                setStatus('Deriv tick error · ' + (data.error.message || 'subscription failed'));
                return;
            }
            if (data.req_id === reqId && data.history) {
                const prices = data.history.prices || [];
                digitsRef.current = prices.slice(-1000).map((price: number) => lastDigit(Number(price), pip)).join('');
                setLastDigits(digitsRef.current.slice(-40));
                subscriptionId = data.subscription?.id;
                setStatus(subscriptionId ? 'LIVE · direct Deriv WebSocket' : 'History loaded · waiting for live ticks');
                return;
            }
            const tick = data.tick;
            if (!tick || tick.symbol !== symbol) return;
            if (data.subscription?.id !== undefined) subscriptionId = data.subscription.id;
            if (subscriptionId !== undefined && data.subscription?.id !== subscriptionId) return;
            const digit = lastDigit(Number(tick.quote), Number(tick.pip_size || pip));
            digitsRef.current = (digitsRef.current + digit).slice(-1000);
            setLastDigits(digitsRef.current.slice(-40));
            setStatus('LIVE · direct Deriv WebSocket');
            if (!runningRef.current || busyRef.current) return;
            const activeRecovery = recoveryRef.current;
            const over = parsePatterns(patternsRef.current.over);
            const under = parsePatterns(patternsRef.current.under);
            let side: Side | null = null;
            if (activeRecovery) side = activeRecovery.side;
            else if (matchesTail(digitsRef.current, over)) side = 'over';
            else if (matchesTail(digitsRef.current, under)) side = 'under';
            if (side) {
                const isRecovery = Boolean(activeRecovery && activeRecovery.side === side);
                const amount = isRecovery ? activeRecovery!.amount : Number(stake);
                const step = isRecovery ? activeRecovery!.step : 0;
                void executeTrade(side, isRecovery, amount, step);
            }
        });
        api.send({ ticks_history: symbol, count: 1000, end: 'latest', style: 'ticks', subscribe: 1, req_id: reqId });
        return () => {
            disposed = true; listener.unsubscribe();
            if (subscriptionId !== undefined) api.send({ forget: subscriptionId });
        };
    }, [connectionStatus, symbol, markets, stake, executeTrade]);

    const start = () => {
        const over = parsePatterns(overPatterns);
        const under = parsePatterns(underPatterns);
        if (connectionStatus !== CONNECTION_STATUS.OPENED || !api_base.api) {
            setStatus('Deriv is not connected. Login/connect first.');
            addLog('START blocked · Deriv connection is not open');
            return;
        }
        if (!markets.length) {
            setStatus('Markets are still loading. Wait for the Volatility list.');
            addLog('START blocked · waiting for market list');
            return;
        }
        if (!over.length && !under.length && !recoveryRef.current) {
            setStatus('Enter digits in Over 2 or Under 7 box. Example: 001, 010, 0021');
            addLog('START blocked · no valid digit patterns');
            return;
        }
        if (!(Number(stake) > 0) || !(Number(multiplier) > 1) || !(Number(maxSteps) >= 1)) {
            setStatus('Check stake, multiplier and recovery limit.');
            return;
        }
        runningRef.current = true; setRunning(true);
        setStatus('VIii running · watching direct Deriv ticks for ' + symbol);
        addLog('VIii started · watching Deriv ticks for ' + symbol);
    };
    const stop = () => {
        runningRef.current = false; setRunning(false);
        addLog('Stopped by user');
    };

    return <section className='viii-page'>
        <header className='viii-page__header'><div><span>DIRECT DERIV WEBSOCKET · NO CHART REQUIRED</span><h2>VIii</h2><p>Enter one or more digit sequences for immediate entry.</p></div><b className={running ? 'is-running' : ''}>{running ? 'RUNNING' : 'STOPPED'}</b></header>
        <div className='viii-page__market'>
            <label>SELECT VOLATILITY MARKET<select value={symbol} onChange={event => setSymbol(event.target.value)} disabled={!markets.length}>{markets.map(market => <option key={market.symbol} value={market.symbol}>{market.display_name} · {market.symbol}</option>)}</select></label>
            <span>{status}</span>
        </div>
        <div className='viii-page__patterns'>
            <article><h3>OVER 2 · ENTRY PATTERNS</h3><textarea inputMode='numeric' value={overPatterns} onChange={event => setOverPatterns(event.target.value.replace(/[^0-9,\\s]/g, ''))} placeholder='001, 010, 0021' /><p>Separate patterns with commas. Example: 001, 010, 0021.</p><b>On loss: repeat OVER 3 with Martingale</b></article>
            <article><h3>UNDER 7 · ENTRY PATTERNS</h3><textarea inputMode='numeric' value={underPatterns} onChange={event => setUnderPatterns(event.target.value.replace(/[^0-9,\\s]/g, ''))} placeholder='445, 778, 1234' /><p>Separate patterns with commas. Example: 445, 778, 1234.</p><b>On loss: repeat UNDER 6 with Martingale</b></article>
        </div>
        <div className='viii-page__settings'>
            <label>Base stake (USD)<input type='number' min='0.35' step='0.01' value={stake} onChange={event => setStake(event.target.value)} /></label>
            <label>Martingale multiplier<input type='number' min='1.01' step='0.1' value={multiplier} onChange={event => setMultiplier(event.target.value)} /></label>
            <label>Maximum recovery losses<input type='number' min='1' max='10' step='1' value={maxSteps} onChange={event => setMaxSteps(event.target.value)} /></label>
        </div>
        <div className='viii-page__actions'><button onClick={start} disabled={running || busy}>START</button><button onClick={stop} disabled={!running}>STOP</button><span>{busy ? 'Trade processing…' : recovery ? 'Recovery ' + recovery.side.toUpperCase() + ' · step ' + recovery.step + ' · stake $' + recovery.amount.toFixed(2) : 'Waiting for a pattern'}</span></div>
        <div className='viii-page__ticks'><b>Recent Deriv last digits</b><div>{lastDigits.split('').map((digit, index) => <i key={index}>{digit}</i>)}</div></div>
        <article className='viii-page__log'><h3>Trade activity</h3>{log.length ? log.map((line, index) => <p key={index}>{line}</p>) : <p>Trade events will appear here.</p>}</article>
        <p className='viii-page__notice'>VIii uses the app's authenticated Deriv WebSocket directly and does not depend on Chart. When START is active, a matching sequence places a real trade. Martingale can increase losses; keep a strict recovery limit and test on demo first.</p>
    </section>;
});
export default Viii;
 + amount.toFixed(2));
            const proposalResponse = await sendRequest({
                proposal: 1, amount, basis: 'stake', contract_type: contractType,
                currency: 'USD', duration: 1, duration_unit: 't', symbol, barrier,
            });
            const proposalId = proposalResponse?.proposal?.id;
            if (!proposalId) throw new Error('Deriv did not return a proposal ID');
            const buyResponse = await sendRequest({ buy: proposalId, price: amount });
            const contractId = Number(buyResponse?.buy?.contract_id);
            if (!contractId) throw new Error('Deriv did not confirm the purchase');
            addLog('Trade bought · #' + contractId + ' · waiting for result');
            const contract = await waitForContract(contractId);
            const profit = Number(contract.profit || 0);
            const won = profit > 0;
            addLog((won ? 'WIN' : 'LOSS') + ' · P/L $' + profit.toFixed(2));
            if (won) {
                setRecovery(null); recoveryRef.current = null;
                addLog('Recovery cleared · waiting for a fresh pattern');
            } else {
                const nextStep = isRecovery ? step + 1 : 1;
                const nextAmount = Number(stake) * Math.pow(Number(multiplier), nextStep);
                const next = { side, step: nextStep, amount: nextAmount };
                if (nextStep >= Number(maxSteps)) {
                    setRecovery(null); recoveryRef.current = null;
                    runningRef.current = false; setRunning(false);
                    addLog('Recovery limit reached. VIii stopped for safety.');
                } else {
                    setRecovery(next); recoveryRef.current = next;
                    addLog('Next recovery: ' + (side === 'over' ? 'OVER 3' : 'UNDER 6') + ' · step ' + nextStep + ' · stake $' + nextAmount.toFixed(2));
                }
            }
        } catch (error) {
            addLog('TRADE ERROR · ' + (error instanceof Error ? error.message : 'Unknown Deriv error'));
            runningRef.current = false; setRunning(false);
        } finally {
            busyRef.current = false; setBusy(false);
        }
    }, [symbol, stake, multiplier, maxSteps, addLog]);

    // Independent Deriv WebSocket tick subscription. This does not use SmartChart,
    // Chart state, chart subscriptions, or a second socket connection.
    useEffect(() => {
        if (connectionStatus !== CONNECTION_STATUS.OPENED || !symbol || !api_base.api) return;
        const api = api_base.api;
        let disposed = false;
        let subscriptionId: string | number | undefined;
        const reqId = ++viiiRequestId;
        const pip = markets.find(market => market.symbol === symbol)?.pip_size || 2;
        const listener = api.onMessage().subscribe((message: any) => {
            const data = message?.data ?? message;
            if (disposed || !data) return;
            if (data.error && data.req_id === reqId) {
                setStatus('Deriv tick error · ' + (data.error.message || 'subscription failed'));
                return;
            }
            if (data.req_id === reqId && data.history) {
                const prices = data.history.prices || [];
                digitsRef.current = prices.slice(-1000).map((price: number) => lastDigit(Number(price), pip)).join('');
                setLastDigits(digitsRef.current.slice(-40));
                subscriptionId = data.subscription?.id;
                setStatus(subscriptionId ? 'LIVE · direct Deriv WebSocket' : 'History loaded · waiting for live ticks');
                return;
            }
            const tick = data.tick;
            if (!tick || tick.symbol !== symbol) return;
            if (data.subscription?.id !== undefined) subscriptionId = data.subscription.id;
            if (subscriptionId !== undefined && data.subscription?.id !== subscriptionId) return;
            const digit = lastDigit(Number(tick.quote), Number(tick.pip_size || pip));
            digitsRef.current = (digitsRef.current + digit).slice(-1000);
            setLastDigits(digitsRef.current.slice(-40));
            setStatus('LIVE · direct Deriv WebSocket');
            if (!runningRef.current || busyRef.current) return;
            const activeRecovery = recoveryRef.current;
            const over = parsePatterns(patternsRef.current.over);
            const under = parsePatterns(patternsRef.current.under);
            let side: Side | null = null;
            if (activeRecovery) side = activeRecovery.side;
            else if (matchesTail(digitsRef.current, over)) side = 'over';
            else if (matchesTail(digitsRef.current, under)) side = 'under';
            if (side) {
                const isRecovery = Boolean(activeRecovery && activeRecovery.side === side);
                const amount = isRecovery ? activeRecovery!.amount : Number(stake);
                const step = isRecovery ? activeRecovery!.step : 0;
                void executeTrade(side, isRecovery, amount, step);
            }
        });
        api.send({ ticks_history: symbol, count: 1000, end: 'latest', style: 'ticks', subscribe: 1, req_id: reqId });
        return () => {
            disposed = true; listener.unsubscribe();
            if (subscriptionId !== undefined) api.send({ forget: subscriptionId });
        };
    }, [connectionStatus, symbol, markets, stake, executeTrade]);

    const start = () => {
        const over = parsePatterns(overPatterns);
        const under = parsePatterns(underPatterns);
        if (connectionStatus !== CONNECTION_STATUS.OPENED || !api_base.api) {
            setStatus('Deriv is not connected. Login/connect first.');
            addLog('START blocked · Deriv connection is not open');
            return;
        }
        if (!markets.length) {
            setStatus('Markets are still loading. Wait for the Volatility list.');
            addLog('START blocked · waiting for market list');
            return;
        }
        if (!over.length && !under.length && !recoveryRef.current) {
            setStatus('Enter digits in Over 2 or Under 7 box. Example: 001, 010, 0021');
            addLog('START blocked · no valid digit patterns');
            return;
        }
        if (!(Number(stake) > 0) || !(Number(multiplier) > 1) || !(Number(maxSteps) >= 1)) {
            setStatus('Check stake, multiplier and recovery limit.');
            return;
        }
        runningRef.current = true; setRunning(true);
        setStatus('VIii running · watching direct Deriv ticks for ' + symbol);
        addLog('VIii started · watching Deriv ticks for ' + symbol);
    };
    const stop = () => {
        runningRef.current = false; setRunning(false);
        addLog('Stopped by user');
    };

    return <section className='viii-page'>
        <header className='viii-page__header'><div><span>DIRECT DERIV WEBSOCKET · NO CHART REQUIRED</span><h2>VIii</h2><p>Enter one or more digit sequences for immediate entry.</p></div><b className={running ? 'is-running' : ''}>{running ? 'RUNNING' : 'STOPPED'}</b></header>
        <div className='viii-page__market'>
            <label>SELECT VOLATILITY MARKET<select value={symbol} onChange={event => setSymbol(event.target.value)} disabled={!markets.length}>{markets.map(market => <option key={market.symbol} value={market.symbol}>{market.display_name} · {market.symbol}</option>)}</select></label>
            <span>{status}</span>
        </div>
        <div className='viii-page__patterns'>
            <article><h3>OVER 2 · ENTRY PATTERNS</h3><textarea inputMode='numeric' value={overPatterns} onChange={event => setOverPatterns(event.target.value.replace(/[^0-9,\\s]/g, ''))} placeholder='001, 010, 0021' /><p>Separate patterns with commas. Example: 001, 010, 0021.</p><b>On loss: repeat OVER 3 with Martingale</b></article>
            <article><h3>UNDER 7 · ENTRY PATTERNS</h3><textarea inputMode='numeric' value={underPatterns} onChange={event => setUnderPatterns(event.target.value.replace(/[^0-9,\\s]/g, ''))} placeholder='445, 778, 1234' /><p>Separate patterns with commas. Example: 445, 778, 1234.</p><b>On loss: repeat UNDER 6 with Martingale</b></article>
        </div>
        <div className='viii-page__settings'>
            <label>Base stake (USD)<input type='number' min='0.35' step='0.01' value={stake} onChange={event => setStake(event.target.value)} /></label>
            <label>Martingale multiplier<input type='number' min='1.01' step='0.1' value={multiplier} onChange={event => setMultiplier(event.target.value)} /></label>
            <label>Maximum recovery losses<input type='number' min='1' max='10' step='1' value={maxSteps} onChange={event => setMaxSteps(event.target.value)} /></label>
        </div>
        <div className='viii-page__actions'><button onClick={start} disabled={running || busy}>START</button><button onClick={stop} disabled={!running}>STOP</button><span>{busy ? 'Trade processing…' : recovery ? 'Recovery ' + recovery.side.toUpperCase() + ' · step ' + recovery.step + ' · stake $' + recovery.amount.toFixed(2) : 'Waiting for a pattern'}</span></div>
        <div className='viii-page__ticks'><b>Recent Deriv last digits</b><div>{lastDigits.split('').map((digit, index) => <i key={index}>{digit}</i>)}</div></div>
        <article className='viii-page__log'><h3>Trade activity</h3>{log.length ? log.map((line, index) => <p key={index}>{line}</p>) : <p>Trade events will appear here.</p>}</article>
        <p className='viii-page__notice'>VIii uses the app's authenticated Deriv WebSocket directly and does not depend on Chart. When START is active, a matching sequence places a real trade. Martingale can increase losses; keep a strict recovery limit and test on demo first.</p>
    </section>;
});
export default Viii;
 + amount.toFixed(2));
            const proposalResponse = await sendRequest({
                proposal: 1, amount, basis: 'stake', contract_type: contractType,
                currency: 'USD', duration: 1, duration_unit: 't', symbol, barrier,
            });
            const proposalId = proposalResponse?.proposal?.id;
            if (!proposalId) throw new Error('Deriv did not return a proposal ID');
            const buyResponse = await sendRequest({ buy: proposalId, price: amount });
            const contractId = Number(buyResponse?.buy?.contract_id);
            if (!contractId) throw new Error('Deriv did not confirm the purchase');
            addLog('Trade bought · #' + contractId + ' · waiting for result');
            const contract = await waitForContract(contractId);
            const profit = Number(contract.profit || 0);
            const won = profit > 0;
            addLog((won ? 'WIN' : 'LOSS') + ' · P/L $' + profit.toFixed(2));
            if (won) {
                setRecovery(null); recoveryRef.current = null;
                addLog('Recovery cleared · waiting for a fresh pattern');
            } else {
                const nextStep = isRecovery ? step + 1 : 1;
                const nextAmount = Number(stake) * Math.pow(Number(multiplier), nextStep);
                const next = { side, step: nextStep, amount: nextAmount };
                if (nextStep >= Number(maxSteps)) {
                    setRecovery(null); recoveryRef.current = null;
                    runningRef.current = false; setRunning(false);
                    addLog('Recovery limit reached. VIii stopped for safety.');
                } else {
                    setRecovery(next); recoveryRef.current = next;
                    addLog('Next recovery: ' + (side === 'over' ? 'OVER 3' : 'UNDER 6') + ' · step ' + nextStep + ' · stake $' + nextAmount.toFixed(2));
                }
            }
        } catch (error) {
            addLog('TRADE ERROR · ' + (error instanceof Error ? error.message : 'Unknown Deriv error'));
            runningRef.current = false; setRunning(false);
        } finally {
            busyRef.current = false; setBusy(false);
        }
    }, [symbol, stake, multiplier, maxSteps, addLog]);

    // Independent Deriv WebSocket tick subscription. This does not use SmartChart,
    // Chart state, chart subscriptions, or a second socket connection.
    useEffect(() => {
        if (connectionStatus !== CONNECTION_STATUS.OPENED || !symbol || !api_base.api) return;
        const api = api_base.api;
        let disposed = false;
        let subscriptionId: string | number | undefined;
        const reqId = ++viiiRequestId;
        const pip = markets.find(market => market.symbol === symbol)?.pip_size || 2;
        const listener = api.onMessage().subscribe((message: any) => {
            const data = message?.data ?? message;
            if (disposed || !data) return;
            if (data.error && data.req_id === reqId) {
                setStatus('Deriv tick error · ' + (data.error.message || 'subscription failed'));
                return;
            }
            if (data.req_id === reqId && data.history) {
                const prices = data.history.prices || [];
                digitsRef.current = prices.slice(-1000).map((price: number) => lastDigit(Number(price), pip)).join('');
                setLastDigits(digitsRef.current.slice(-40));
                subscriptionId = data.subscription?.id;
                setStatus(subscriptionId ? 'LIVE · direct Deriv WebSocket' : 'History loaded · waiting for live ticks');
                return;
            }
            const tick = data.tick;
            if (!tick || tick.symbol !== symbol) return;
            if (data.subscription?.id !== undefined) subscriptionId = data.subscription.id;
            if (subscriptionId !== undefined && data.subscription?.id !== subscriptionId) return;
            const digit = lastDigit(Number(tick.quote), Number(tick.pip_size || pip));
            digitsRef.current = (digitsRef.current + digit).slice(-1000);
            setLastDigits(digitsRef.current.slice(-40));
            setStatus('LIVE · direct Deriv WebSocket');
            if (!runningRef.current || busyRef.current) return;
            const activeRecovery = recoveryRef.current;
            const over = parsePatterns(patternsRef.current.over);
            const under = parsePatterns(patternsRef.current.under);
            let side: Side | null = null;
            if (activeRecovery) side = activeRecovery.side;
            else if (matchesTail(digitsRef.current, over)) side = 'over';
            else if (matchesTail(digitsRef.current, under)) side = 'under';
            if (side) {
                const isRecovery = Boolean(activeRecovery && activeRecovery.side === side);
                const amount = isRecovery ? activeRecovery!.amount : Number(stake);
                const step = isRecovery ? activeRecovery!.step : 0;
                void executeTrade(side, isRecovery, amount, step);
            }
        });
        api.send({ ticks_history: symbol, count: 1000, end: 'latest', style: 'ticks', subscribe: 1, req_id: reqId });
        return () => {
            disposed = true; listener.unsubscribe();
            if (subscriptionId !== undefined) api.send({ forget: subscriptionId });
        };
    }, [connectionStatus, symbol, markets, stake, executeTrade]);

    const start = () => {
        const over = parsePatterns(overPatterns);
        const under = parsePatterns(underPatterns);
        if (connectionStatus !== CONNECTION_STATUS.OPENED || !api_base.api) {
            setStatus('Deriv is not connected. Login/connect first.');
            addLog('START blocked · Deriv connection is not open');
            return;
        }
        if (!markets.length) {
            setStatus('Markets are still loading. Wait for the Volatility list.');
            addLog('START blocked · waiting for market list');
            return;
        }
        if (!over.length && !under.length && !recoveryRef.current) {
            setStatus('Enter digits in Over 2 or Under 7 box. Example: 001, 010, 0021');
            addLog('START blocked · no valid digit patterns');
            return;
        }
        if (!(Number(stake) > 0) || !(Number(multiplier) > 1) || !(Number(maxSteps) >= 1)) {
            setStatus('Check stake, multiplier and recovery limit.');
            return;
        }
        runningRef.current = true; setRunning(true);
        setStatus('VIii running · watching direct Deriv ticks for ' + symbol);
        addLog('VIii started · watching Deriv ticks for ' + symbol);
    };
    const stop = () => {
        runningRef.current = false; setRunning(false);
        addLog('Stopped by user');
    };

    return <section className='viii-page'>
        <header className='viii-page__header'><div><span>DIRECT DERIV WEBSOCKET · NO CHART REQUIRED</span><h2>VIii</h2><p>Enter one or more digit sequences for immediate entry.</p></div><b className={running ? 'is-running' : ''}>{running ? 'RUNNING' : 'STOPPED'}</b></header>
        <div className='viii-page__market'>
            <label>SELECT VOLATILITY MARKET<select value={symbol} onChange={event => setSymbol(event.target.value)} disabled={!markets.length}>{markets.map(market => <option key={market.symbol} value={market.symbol}>{market.display_name} · {market.symbol}</option>)}</select></label>
            <span>{status}</span>
        </div>
        <div className='viii-page__patterns'>
            <article><h3>OVER 2 · ENTRY PATTERNS</h3><textarea inputMode='numeric' value={overPatterns} onChange={event => setOverPatterns(event.target.value.replace(/[^0-9,\\s]/g, ''))} placeholder='001, 010, 0021' /><p>Separate patterns with commas. Example: 001, 010, 0021.</p><b>On loss: repeat OVER 3 with Martingale</b></article>
            <article><h3>UNDER 7 · ENTRY PATTERNS</h3><textarea inputMode='numeric' value={underPatterns} onChange={event => setUnderPatterns(event.target.value.replace(/[^0-9,\\s]/g, ''))} placeholder='445, 778, 1234' /><p>Separate patterns with commas. Example: 445, 778, 1234.</p><b>On loss: repeat UNDER 6 with Martingale</b></article>
        </div>
        <div className='viii-page__settings'>
            <label>Base stake (USD)<input type='number' min='0.35' step='0.01' value={stake} onChange={event => setStake(event.target.value)} /></label>
            <label>Martingale multiplier<input type='number' min='1.01' step='0.1' value={multiplier} onChange={event => setMultiplier(event.target.value)} /></label>
            <label>Maximum recovery losses<input type='number' min='1' max='10' step='1' value={maxSteps} onChange={event => setMaxSteps(event.target.value)} /></label>
        </div>
        <div className='viii-page__actions'><button onClick={start} disabled={running || busy}>START</button><button onClick={stop} disabled={!running}>STOP</button><span>{busy ? 'Trade processing…' : recovery ? 'Recovery ' + recovery.side.toUpperCase() + ' · step ' + recovery.step + ' · stake $' + recovery.amount.toFixed(2) : 'Waiting for a pattern'}</span></div>
        <div className='viii-page__ticks'><b>Recent Deriv last digits</b><div>{lastDigits.split('').map((digit, index) => <i key={index}>{digit}</i>)}</div></div>
        <article className='viii-page__log'><h3>Trade activity</h3>{log.length ? log.map((line, index) => <p key={index}>{line}</p>) : <p>Trade events will appear here.</p>}</article>
        <p className='viii-page__notice'>VIii uses the app's authenticated Deriv WebSocket directly and does not depend on Chart. When START is active, a matching sequence places a real trade. Martingale can increase losses; keep a strict recovery limit and test on demo first.</p>
    </section>;
});
export default Viii;
 + amount.toFixed(2));
            const proposalResponse = await sendRequest({
                proposal: 1, amount, basis: 'stake', contract_type: contractType,
                currency: 'USD', duration: 1, duration_unit: 't', symbol, barrier,
            });
            const proposalId = proposalResponse?.proposal?.id;
            if (!proposalId) throw new Error('Deriv did not return a proposal ID');
            const buyResponse = await sendRequest({ buy: proposalId, price: amount });
            const contractId = Number(buyResponse?.buy?.contract_id);
            if (!contractId) throw new Error('Deriv did not confirm the purchase');
            addLog('Trade bought · #' + contractId + ' · waiting for result');
            const contract = await waitForContract(contractId);
            const profit = Number(contract.profit || 0);
            const won = profit > 0;
            addLog((won ? 'WIN' : 'LOSS') + ' · P/L $' + profit.toFixed(2));
            if (won) {
                setRecovery(null); recoveryRef.current = null;
                addLog('Recovery cleared · waiting for a fresh pattern');
            } else {
                const nextStep = isRecovery ? step + 1 : 1;
                const nextAmount = Number(stake) * Math.pow(Number(multiplier), nextStep);
                const next = { side, step: nextStep, amount: nextAmount };
                if (nextStep >= Number(maxSteps)) {
                    setRecovery(null); recoveryRef.current = null;
                    runningRef.current = false; setRunning(false);
                    addLog('Recovery limit reached. VIii stopped for safety.');
                } else {
                    setRecovery(next); recoveryRef.current = next;
                    addLog('Next recovery: ' + (side === 'over' ? 'OVER 3' : 'UNDER 6') + ' · step ' + nextStep + ' · stake $' + nextAmount.toFixed(2));
                }
            }
        } catch (error) {
            addLog('TRADE ERROR · ' + (error instanceof Error ? error.message : 'Unknown Deriv error'));
            runningRef.current = false; setRunning(false);
        } finally {
            busyRef.current = false; setBusy(false);
        }
    }, [symbol, stake, multiplier, maxSteps, addLog]);

    // Independent Deriv WebSocket tick subscription. This does not use SmartChart,
    // Chart state, chart subscriptions, or a second socket connection.
    useEffect(() => {
        if (connectionStatus !== CONNECTION_STATUS.OPENED || !symbol || !api_base.api) return;
        const api = api_base.api;
        let disposed = false;
        let subscriptionId: string | number | undefined;
        const reqId = ++viiiRequestId;
        const pip = markets.find(market => market.symbol === symbol)?.pip_size || 2;
        const listener = api.onMessage().subscribe((message: any) => {
            const data = message?.data ?? message;
            if (disposed || !data) return;
            if (data.error && data.req_id === reqId) {
                setStatus('Deriv tick error · ' + (data.error.message || 'subscription failed'));
                return;
            }
            if (data.req_id === reqId && data.history) {
                const prices = data.history.prices || [];
                digitsRef.current = prices.slice(-1000).map((price: number) => lastDigit(Number(price), pip)).join('');
                setLastDigits(digitsRef.current.slice(-40));
                subscriptionId = data.subscription?.id;
                setStatus(subscriptionId ? 'LIVE · direct Deriv WebSocket' : 'History loaded · waiting for live ticks');
                return;
            }
            const tick = data.tick;
            if (!tick || tick.symbol !== symbol) return;
            if (data.subscription?.id !== undefined) subscriptionId = data.subscription.id;
            if (subscriptionId !== undefined && data.subscription?.id !== subscriptionId) return;
            const digit = lastDigit(Number(tick.quote), Number(tick.pip_size || pip));
            digitsRef.current = (digitsRef.current + digit).slice(-1000);
            setLastDigits(digitsRef.current.slice(-40));
            setStatus('LIVE · direct Deriv WebSocket');
            if (!runningRef.current || busyRef.current) return;
            const activeRecovery = recoveryRef.current;
            const over = parsePatterns(patternsRef.current.over);
            const under = parsePatterns(patternsRef.current.under);
            let side: Side | null = null;
            if (activeRecovery) side = activeRecovery.side;
            else if (matchesTail(digitsRef.current, over)) side = 'over';
            else if (matchesTail(digitsRef.current, under)) side = 'under';
            if (side) {
                const isRecovery = Boolean(activeRecovery && activeRecovery.side === side);
                const amount = isRecovery ? activeRecovery!.amount : Number(stake);
                const step = isRecovery ? activeRecovery!.step : 0;
                void executeTrade(side, isRecovery, amount, step);
            }
        });
        api.send({ ticks_history: symbol, count: 1000, end: 'latest', style: 'ticks', subscribe: 1, req_id: reqId });
        return () => {
            disposed = true; listener.unsubscribe();
            if (subscriptionId !== undefined) api.send({ forget: subscriptionId });
        };
    }, [connectionStatus, symbol, markets, stake, executeTrade]);

    const start = () => {
        const over = parsePatterns(overPatterns);
        const under = parsePatterns(underPatterns);
        if (connectionStatus !== CONNECTION_STATUS.OPENED || !api_base.api) {
            setStatus('Deriv is not connected. Login/connect first.');
            addLog('START blocked · Deriv connection is not open');
            return;
        }
        if (!markets.length) {
            setStatus('Markets are still loading. Wait for the Volatility list.');
            addLog('START blocked · waiting for market list');
            return;
        }
        if (!over.length && !under.length && !recoveryRef.current) {
            setStatus('Enter digits in Over 2 or Under 7 box. Example: 001, 010, 0021');
            addLog('START blocked · no valid digit patterns');
            return;
        }
        if (!(Number(stake) > 0) || !(Number(multiplier) > 1) || !(Number(maxSteps) >= 1)) {
            setStatus('Check stake, multiplier and recovery limit.');
            return;
        }
        runningRef.current = true; setRunning(true);
        setStatus('VIii running · watching direct Deriv ticks for ' + symbol);
        addLog('VIii started · watching Deriv ticks for ' + symbol);
    };
    const stop = () => {
        runningRef.current = false; setRunning(false);
        addLog('Stopped by user');
    };

    return <section className='viii-page'>
        <header className='viii-page__header'><div><span>DIRECT DERIV WEBSOCKET · NO CHART REQUIRED</span><h2>VIii</h2><p>Enter one or more digit sequences for immediate entry.</p></div><b className={running ? 'is-running' : ''}>{running ? 'RUNNING' : 'STOPPED'}</b></header>
        <div className='viii-page__market'>
            <label>SELECT VOLATILITY MARKET<select value={symbol} onChange={event => setSymbol(event.target.value)} disabled={!markets.length}>{markets.map(market => <option key={market.symbol} value={market.symbol}>{market.display_name} · {market.symbol}</option>)}</select></label>
            <span>{status}</span>
        </div>
        <div className='viii-page__patterns'>
            <article><h3>OVER 2 · ENTRY PATTERNS</h3><textarea inputMode='numeric' value={overPatterns} onChange={event => setOverPatterns(event.target.value.replace(/[^0-9,\\s]/g, ''))} placeholder='001, 010, 0021' /><p>Separate patterns with commas. Example: 001, 010, 0021.</p><b>On loss: repeat OVER 3 with Martingale</b></article>
            <article><h3>UNDER 7 · ENTRY PATTERNS</h3><textarea inputMode='numeric' value={underPatterns} onChange={event => setUnderPatterns(event.target.value.replace(/[^0-9,\\s]/g, ''))} placeholder='445, 778, 1234' /><p>Separate patterns with commas. Example: 445, 778, 1234.</p><b>On loss: repeat UNDER 6 with Martingale</b></article>
        </div>
        <div className='viii-page__settings'>
            <label>Base stake (USD)<input type='number' min='0.35' step='0.01' value={stake} onChange={event => setStake(event.target.value)} /></label>
            <label>Martingale multiplier<input type='number' min='1.01' step='0.1' value={multiplier} onChange={event => setMultiplier(event.target.value)} /></label>
            <label>Maximum recovery losses<input type='number' min='1' max='10' step='1' value={maxSteps} onChange={event => setMaxSteps(event.target.value)} /></label>
        </div>
        <div className='viii-page__actions'><button onClick={start} disabled={running || busy}>START</button><button onClick={stop} disabled={!running}>STOP</button><span>{busy ? 'Trade processing…' : recovery ? 'Recovery ' + recovery.side.toUpperCase() + ' · step ' + recovery.step + ' · stake $' + recovery.amount.toFixed(2) : 'Waiting for a pattern'}</span></div>
        <div className='viii-page__ticks'><b>Recent Deriv last digits</b><div>{lastDigits.split('').map((digit, index) => <i key={index}>{digit}</i>)}</div></div>
        <article className='viii-page__log'><h3>Trade activity</h3>{log.length ? log.map((line, index) => <p key={index}>{line}</p>) : <p>Trade events will appear here.</p>}</article>
        <p className='viii-page__notice'>VIii uses the app's authenticated Deriv WebSocket directly and does not depend on Chart. When START is active, a matching sequence places a real trade. Martingale can increase losses; keep a strict recovery limit and test on demo first.</p>
    </section>;
});
export default Viii;
