import React, { useCallback, useEffect, useRef, useState } from 'react';
import { observer } from 'mobx-react-lite';
import { api_base } from '@/external/bot-skeleton';
import { CONNECTION_STATUS } from '@/external/bot-skeleton/services/api/observables/connection-status-stream';
import { useApiBase } from '@/hooks/useApiBase';
import './viii.scss';

type Market = { symbol: string; display_name: string };
type Tick = { digit: string; epoch: number };
type Side = 'over' | 'under';
const parsePatterns = (value: string) => value.split(',').map(item => item.trim()).filter(Boolean).filter(item => /^\\d+$/.test(item));
const matchesTail = (digits: string, patterns: string[]) => patterns.some(pattern => digits.endsWith(pattern));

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
    const [recovery, setRecovery] = useState<{ side: Side; step: number; amount: number } | null>(null);
    const runningRef = useRef(false);
    const recoveryRef = useRef(recovery);
    const digitsRef = useRef('');
    const busyRef = useRef(false);
    const patternsRef = useRef({ over: overPatterns, under: underPatterns });
    const addLog = (line: string) => setLog(previous => [new Date().toLocaleTimeString() + ' · ' + line, ...previous].slice(0, 40));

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
                symbol: item.underlying_symbol || item.symbol,
                display_name: item.display_name || item.symbol_display_name || item.underlying_symbol_display_name || item.symbol,
            })).filter((item: Market) => Boolean(item.symbol));
            setMarkets(list);
            if (list.length && !list.some(item => item.symbol === symbol)) setSymbol(list.find(item => item.symbol === 'R_100')?.symbol || list[0].symbol);
        } catch (error) { setStatus(error instanceof Error ? error.message : 'Could not load Deriv markets'); }
    }, [symbol]);

    useEffect(() => {
        if (connectionStatus === CONNECTION_STATUS.OPENED && api_base.api) {
            setStatus('Deriv connected · loading Volatility markets');
            void loadMarkets();
        } else {
            setStatus('Waiting for Deriv connection');
            setRunning(false);
            runningRef.current = false;
        }
    }, [connectionStatus, loadMarkets]);

    const executeTrade = useCallback(async (side: Side, isRecovery: boolean, amount: number, step: number) => {
        const api = api_base.api;
        if (!api || busyRef.current) return;
        busyRef.current = true; setBusy(true);
        const contractType = side === 'over' ? 'DIGITOVER' : 'DIGITUNDER';
        const barrier = side === 'over' ? (isRecovery ? '3' : '2') : (isRecovery ? '6' : '7');
        try {
            addLog(`Buying ${side.toUpperCase()} ${barrier} · stake ${amount.toFixed(2)} · ${isRecovery ? 'recovery ' + step : 'base entry'}`);
            const proposal: any = await api.send({
                proposal: 1, amount, basis: 'stake', contract_type: contractType, currency: 'USD',
                duration: 1, duration_unit: 't', symbol, barrier,
            });
            if (proposal?.error) throw new Error(proposal.error.message || 'Proposal rejected');
            const proposalId = proposal?.proposal?.id;
            if (!proposalId) throw new Error('Deriv did not return a proposal ID');
            const bought: any = await api.send({ buy: proposalId, price: amount });
            if (bought?.error) throw new Error(bought.error.message || 'Buy rejected');
            const contractId = bought?.buy?.contract_id;
            if (!contractId) throw new Error('Deriv did not confirm the purchase');
            addLog(`Trade purchased · contract #${contractId} · waiting for settlement`);
            const sub: any = await api.send({ proposal_open_contract: 1, contract_id: contractId, subscribe: 1 });
            const subId = sub?.subscription?.id;
            const listener = api.onMessage().subscribe((message: any) => {
                const data = message?.data ?? message;
                const contract = data?.proposal_open_contract;
                if (!contract || Number(contract.contract_id) !== Number(contractId) || !contract.is_sold) return;
                listener.unsubscribe();
                if (subId) api.send({ forget: subId });
                const won = Number(contract.profit) > 0;
                addLog(`${won ? 'WIN' : 'LOSS'} · P/L ${Number(contract.profit || 0).toFixed(2)}`);
                if (won) {
                    setRecovery(null); recoveryRef.current = null;
                    addLog('Recovery cleared · waiting for the next matching pattern');
                } else {
                    const current = recoveryRef.current;
                    const nextStep = current && current.side === side ? current.step + 1 : 1;
                    const baseAmount = Number(stake);
                    const nextAmount = baseAmount * Math.pow(Number(multiplier), nextStep);
                    const next = { side, step: nextStep, amount: nextAmount };
                    setRecovery(next); recoveryRef.current = next;
                    if (nextStep >= Number(maxSteps)) {
                        runningRef.current = false; setRunning(false);
                        addLog('Maximum recovery steps reached · VIii stopped for safety');
                    }
                }
                busyRef.current = false; setBusy(false);
            });
        } catch (error) {
            addLog('Trade error · ' + (error instanceof Error ? error.message : 'Unknown Deriv error'));
            busyRef.current = false; setBusy(false);
        }
    }, [symbol, stake, multiplier, maxSteps]);

    useEffect(() => {
        if (connectionStatus !== CONNECTION_STATUS.OPENED || !symbol) return;
        const api = api_base.api;
        if (!api) return;
        let disposed = false;
        let subscriptionId: string | undefined;
        const reqId = Date.now();
        const listener = api.onMessage().subscribe((message: any) => {
            const data = message?.data ?? message;
            if (disposed || !data) return;
            if (data.req_id === reqId && data.history) {
                const prices = data.history.prices || [];
                const times = data.history.times || [];
                const seeded = prices.map((price: number, index: number) => {
                    const pip = Number(markets.find(m => m.symbol === symbol)?.symbol ? 2 : 2);
                    return { digit: Number(Number(price).toFixed(pip).replace('.', '').slice(-1)).toString(), epoch: Number(times[index]) };
                });
                digitsRef.current = seeded.slice(-1000).map((tick: Tick) => tick.digit).join('');
                setLastDigits(digitsRef.current.slice(-40));
                subscriptionId = data.subscription?.id;
                setStatus(subscriptionId ? 'LIVE · Deriv WebSocket' : 'History loaded · waiting for live ticks');
                return;
            }
            if (data.tick && subscriptionId && data.subscription?.id === subscriptionId) {
                const digit = Number(Number(data.tick.quote).toFixed(Number(data.tick.pip_size || 2)).replace('.', '').slice(-1)).toString();
                digitsRef.current = (digitsRef.current + digit).slice(-1000);
                setLastDigits(digitsRef.current.slice(-40));
                setStatus('LIVE · Deriv WebSocket');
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
            }
        });
        api.send({ ticks_history: symbol, count: 1000, end: 'latest', style: 'ticks', subscribe: 1, req_id: reqId });
        return () => { disposed = true; listener.unsubscribe(); if (subscriptionId) api.send({ forget: subscriptionId }); };
    }, [connectionStatus, symbol, markets, executeTrade, stake]);

    const start = () => {
        if (!markets.length || connectionStatus !== CONNECTION_STATUS.OPENED) { setStatus('Connect to Deriv and select a market first'); return; }
        if (!parsePatterns(overPatterns).length && !parsePatterns(underPatterns).length && !recovery) { setStatus('Enter at least one valid digit pattern'); return; }
        if (!(Number(stake) > 0) || !(Number(multiplier) > 1)) { setStatus('Enter a valid stake and multiplier greater than 1'); return; }
        runningRef.current = true; setRunning(true); addLog('VIii started · waiting for configured digit patterns');
    };
    const stop = () => { runningRef.current = false; setRunning(false); addLog('Stopped by user'); };

    return <section className='viii-page'>
        <header className='viii-page__header'><div><span>DERIV LIVE AUTOMATION</span><h2>VIii</h2><p>Digit-sequence triggers with Over/Under recovery.</p></div><b className={running ? 'is-running' : ''}>{running ? 'RUNNING' : 'STOPPED'}</b></header>
        <div className='viii-page__market'>
            <label>SELECT VOLATILITY MARKET<select value={symbol} onChange={event => setSymbol(event.target.value)} disabled={!markets.length}>{markets.map(m => <option key={m.symbol} value={m.symbol}>{m.display_name} · {m.symbol}</option>)}</select></label>
            <span>{status}</span>
        </div>
        <div className='viii-page__patterns'>
            <article><h3>OVER 2 patterns</h3><textarea value={overPatterns} onChange={event => setOverPatterns(event.target.value)} placeholder='001, 010, 0021' /><p>Comma-separated sequences. Match triggers Over 2. On loss, recovery repeats Over 3.</p><b>Recovery: OVER 3</b></article>
            <article><h3>UNDER 7 patterns</h3><textarea value={underPatterns} onChange={event => setUnderPatterns(event.target.value)} placeholder='445, 778, 1234' /><p>Comma-separated sequences. Match triggers Under 7. On loss, recovery repeats Under 6.</p><b>Recovery: UNDER 6</b></article>
        </div>
        <div className='viii-page__settings'>
            <label>Base stake (USD)<input type='number' min='0.35' step='0.01' value={stake} onChange={event => setStake(event.target.value)} /></label>
            <label>Martingale multiplier<input type='number' min='1.01' step='0.1' value={multiplier} onChange={event => setMultiplier(event.target.value)} /></label>
            <label>Maximum recovery losses<input type='number' min='1' max='10' step='1' value={maxSteps} onChange={event => setMaxSteps(event.target.value)} /></label>
        </div>
        <div className='viii-page__actions'><button onClick={start} disabled={running || busy}>START</button><button onClick={stop} disabled={!running}>STOP</button><span>{busy ? 'Trade processing…' : recovery ? `Recovery ${recovery.side.toUpperCase()} · step ${recovery.step} · stake $ ${recovery.amount.toFixed(2)}` : 'Waiting for a pattern'}</span></div>
        <div className='viii-page__ticks'><b>Recent last digits</b><div>{lastDigits.split('').map((digit, index) => <i key={index}>{digit}</i>)}</div></div>
        <article className='viii-page__log'><h3>Trade activity</h3>{log.length ? log.map((line, index) => <p key={index}>{line}</p>) : <p>Trade events will appear here.</p>}</article>
        <p className='viii-page__notice'>VIii places real trades automatically after a matching sequence while START is active. Digit patterns and Martingale do not guarantee a profit. Set a conservative stake and recovery cap; you can STOP at any time.</p>
    </section>;
});
export default Viii;
