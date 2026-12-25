import React, { useCallback, useEffect, useRef, useState } from 'react';
import { observer } from 'mobx-react-lite';
import { api_base } from '@/external/bot-skeleton';
import { CONNECTION_STATUS } from '@/external/bot-skeleton/services/api/observables/connection-status-stream';
import { useStore } from '@/hooks/useStore';
import { useApiBase } from '@/hooks/useApiBase';

type Market = { symbol: string; display_name: string };
type Leg = { label: string; contract_type: 'DIGITUNDER' | 'DIGITOVER'; barrier: number };

let killersReqId = 930000;
const request = (payload: Record<string, unknown>, timeoutMs = 12000): Promise<any> =>
    new Promise((resolve, reject) => {
        const api = api_base.api;
        if (!api || api.connection?.readyState !== 1) return reject(new Error('Deriv connection is not ready.'));
        const req_id = ++killersReqId;
        const sub = api.onMessage().subscribe((message: any) => {
            const data = message?.data ?? message;
            if (data?.req_id !== req_id) return;
            sub.unsubscribe();
            window.clearTimeout(timer);
            if (data.error) reject(new Error(data.error.message || 'Deriv request failed.'));
            else resolve(data);
        });
        const timer = window.setTimeout(() => { sub.unsubscribe(); reject(new Error('Deriv request timed out.')); }, timeoutMs);
        api.send({ ...payload, req_id });
    });

const waitContract = (contractId: number): Promise<any> =>
    new Promise((resolve, reject) => {
        const api = api_base.api;
        if (!api || api.connection?.readyState !== 1) return reject(new Error('Deriv connection disconnected.'));
        const req_id = ++killersReqId;
        const sub = api.onMessage().subscribe((message: any) => {
            const data = message?.data ?? message;
            if (data?.req_id === req_id && data.error) {
                sub.unsubscribe(); window.clearTimeout(timer);
                reject(new Error(data.error.message || 'Could not monitor contract.'));
                return;
            }
            const contract = data?.proposal_open_contract;
            if (contract?.contract_id === contractId && contract.status && contract.status !== 'open') {
                sub.unsubscribe(); window.clearTimeout(timer); resolve(contract);
            }
        });
        const timer = window.setTimeout(() => { sub.unsubscribe(); reject(new Error('Timed out waiting for contract settlement.')); }, 90000);
        api.send({ proposal_open_contract: 1, contract_id: contractId, subscribe: 1, req_id });
    });

const Killers = observer(() => {
    const { client } = useStore();
    const { connectionStatus, isAuthorized } = useApiBase();
    const [markets, setMarkets] = useState<Market[]>([]);
    const [market, setMarket] = useState('R_100');
    const [stake, setStake] = useState('1');
    const [duration, setDuration] = useState('1');
    const [multiplier, setMultiplier] = useState('2');
    const [maxSteps, setMaxSteps] = useState('5');
    const [takeProfit, setTakeProfit] = useState('10');
    const [stopLoss, setStopLoss] = useState('20');
    const [running, setRunning] = useState(false);
    const [pnl, setPnl] = useState(0);
    const [rounds, setRounds] = useState(0);
    const [logs, setLogs] = useState<string[]>([]);
    const runningRef = useRef(false);
    const pnlRef = useRef(0);
    const stakeRef = useRef(0);

    const log = useCallback((message: string) => {
        setLogs(old => [...old.slice(-99), '[' + new Date().toLocaleTimeString() + '] ' + message]);
    }, []);

    const loadMarkets = useCallback(async () => {
        try {
            const api = api_base.api;
            if (!api || api.connection?.readyState !== 1 || connectionStatus !== CONNECTION_STATUS.OPENED) return;
            const list = await api_base.getActiveSymbols();
            const found = (Array.isArray(list) ? list : []).filter((item: any) => {
                const name = [item.display_name, item.symbol_display_name, item.underlying_symbol_display_name].filter(Boolean).join(' ');
                const code = item.underlying_symbol || item.symbol || '';
                return /volatility/i.test(name) || /^(R_(10|15|25|30|50|70|75|90|100)|1HZ(10|15|25|30|50|75|100|150|250)V)$/.test(code);
            }).map((item: any) => ({
                symbol: item.underlying_symbol || item.symbol,
                display_name: item.display_name || item.symbol_display_name || item.underlying_symbol_display_name || item.underlying_symbol || item.symbol,
            })).filter((item: Market) => !!item.symbol);
            setMarkets(found);
            if (found.length && !found.some(item => item.symbol === market)) setMarket(found.find(item => item.symbol === 'R_100')?.symbol || found[0].symbol);
        } catch (error) {
            log(error instanceof Error ? error.message : 'Could not load Deriv markets.');
        }
    }, [connectionStatus, log, market]);

    useEffect(() => { if (connectionStatus === CONNECTION_STATUS.OPENED) void loadMarkets(); }, [connectionStatus, loadMarkets]);

    const execute = async (legs: Leg[], amount: number) => {
        // Fetch quotes concurrently, then buy all legs concurrently to minimize entry skew.
        const quotes = await Promise.all(legs.map(leg => request({
            proposal: 1, amount, basis: 'stake', contract_type: leg.contract_type,
            currency: client.currency, duration: Number(duration), duration_unit: 't',
            barrier: String(leg.barrier), underlying_symbol: market,
        })));
        const buys = await Promise.all(quotes.map((quote, index) => {
            const id = quote?.proposal?.id;
            const ask = Number(quote?.proposal?.ask_price);
            if (!id || !Number.isFinite(ask) || ask <= 0) throw new Error('Deriv returned an invalid quote for ' + legs[index].label + '.');
            return request({ buy: id, price: ask });
        }));
        const ids = buys.map((buy, index) => {
            const id = Number(buy?.buy?.contract_id);
            if (!id) throw new Error('Deriv did not return a contract ID for ' + legs[index].label + '.');
            log('BOUGHT ' + legs[index].label + ' · contract #' + id);
            return id;
        });
        return Promise.all(ids.map(waitContract));
    };

    const start = async () => {
        if (runningRef.current) return;
        if (connectionStatus !== CONNECTION_STATUS.OPENED || !isAuthorized || !client.is_logged_in) {
            log('Connect and authorize your Deriv account before starting.');
            return;
        }
        const base = Number(stake);
        const ticks = Number(duration);
        const multi = Number(multiplier);
        const limit = Number(maxSteps);
        if (!Number.isFinite(base) || base <= 0 || !Number.isInteger(ticks) || ticks < 1 || ticks > 10) {
            log('Stake must be positive and duration must be 1–10 ticks.');
            return;
        }
        if (!Number.isFinite(multi) || multi <= 1 || multi > 100 || !Number.isInteger(limit) || limit < 1 || limit > 10) {
            log('Set Martingale multiplier above 1 (max 100) and max steps from 1 to 10.');
            return;
        }
        if (!market || !client.currency) { log('Select a market and confirm account currency.'); return; }

        runningRef.current = true;
        setRunning(true);
        stakeRef.current = base;
        log('THE KILLERS STARTED · ' + market + ' · ' + ticks + ' tick(s) · first pair UNDER 5 + OVER 4 together.');
        try {
            while (runningRef.current) {
                setRounds(n => n + 1);
                const first = await execute([
                    { label: 'UNDER 5', contract_type: 'DIGITUNDER', barrier: 5 },
                    { label: 'OVER 4', contract_type: 'DIGITOVER', barrier: 4 },
                ], base);
                if (!runningRef.current) break;
                const firstWinner = first.find(result => Number(result.profit || 0) > 0);
                const firstProfit = first.reduce((sum, result) => sum + Number(result.profit || 0), 0);
                pnlRef.current = Number((pnlRef.current + firstProfit).toFixed(2)); setPnl(pnlRef.current);
                first.forEach((result, i) => log('FIRST ' + (i === 0 ? 'UNDER 5' : 'OVER 4') + ' ' + String(result.status || '').toUpperCase() + ' · P/L ' + Number(result.profit || 0).toFixed(2)));
                if (!firstWinner) { log('No winning first leg; restarting first pair.'); continue; }

                const underWon = Number(first[0]?.profit || 0) > 0;
                const secondLeg: Leg = underWon
                    ? { label: 'UNDER 8', contract_type: 'DIGITUNDER', barrier: 8 }
                    : { label: 'OVER 1', contract_type: 'DIGITOVER', barrier: 1 };
                log('FIRST WINNER · ' + (underWon ? 'UNDER 5' : 'OVER 4') + ' · next immediately: ' + secondLeg.label);
                const second = await execute([secondLeg], base);
                if (!runningRef.current) break;
                const secondProfit = Number(second[0]?.profit || 0);
                pnlRef.current = Number((pnlRef.current + secondProfit).toFixed(2)); setPnl(pnlRef.current);
                log(secondLeg.label + ' ' + String(second[0]?.status || '').toUpperCase() + ' · P/L ' + secondProfit.toFixed(2));

                if (secondProfit < 0) {
                    const recoveryLeg: Leg = underWon
                        ? { label: 'UNDER 6 RECOVERY', contract_type: 'DIGITUNDER', barrier: 6 }
                        : { label: 'OVER 3 RECOVERY', contract_type: 'DIGITOVER', barrier: 3 };
                    let recoveryStake = base;
                    let step = 0;
                    let recoveryResult = secondProfit;
                    while (runningRef.current && recoveryResult < 0 && step < limit) {
                        recoveryStake = Number((recoveryStake * multi).toFixed(2));
                        step += 1;
                        log('RECOVERY · ' + recoveryLeg.label + ' · Martingale step ' + step + '/' + limit + ' · stake ' + recoveryStake.toFixed(2));
                        const recovery = await execute([recoveryLeg], recoveryStake);
                        if (!runningRef.current) break;
                        recoveryResult = Number(recovery[0]?.profit || 0);
                        pnlRef.current = Number((pnlRef.current + recoveryResult).toFixed(2)); setPnl(pnlRef.current);
                        log(recoveryLeg.label + ' ' + String(recovery[0]?.status || '').toUpperCase() + ' · P/L ' + recoveryResult.toFixed(2));
                    }
                    if (recoveryResult < 0) {
                        log('MARTINGALE LIMIT REACHED · sequence stopped for safety.');
                        runningRef.current = false;
                        break;
                    }
                }
                const tp = Number(takeProfit) || 0;
                const sl = Number(stopLoss) || 0;
                if ((tp > 0 && pnlRef.current >= tp) || (sl > 0 && pnlRef.current <= -sl)) {
                    log('Take-profit / stop-loss reached. Bot stopped.');
                    runningRef.current = false;
                    break;
                }
                if (runningRef.current) log('Sequence complete · immediately starting the next first pair.');
            }
        } catch (error) {
            log(error instanceof Error ? error.message : 'The Killers stopped after a Deriv error.');
        } finally {
            runningRef.current = false;
            setRunning(false);
            log('THE KILLERS STOPPED.');
        }
    };

    const stop = () => { runningRef.current = false; setRunning(false); log('Stop requested. Active contracts will settle; no next trade will be opened.'); };
    const reset = () => { if (runningRef.current) return; pnlRef.current = 0; setPnl(0); setRounds(0); setLogs([]); };

    return <section className='myg__killers'>
        <div className='myg__stats'>
            <div><span>Sequences</span><strong>{rounds}</strong></div>
            <div><span>Session P/L</span><strong className={pnl >= 0 ? 'myg__positive' : 'myg__negative'}>{pnl >= 0 ? '+' : ''}{pnl.toFixed(2)} {client.currency || ''}</strong></div>
            <div><span>Connection</span><strong>{connectionStatus === CONNECTION_STATUS.OPENED && isAuthorized ? 'Deriv connected' : 'Disconnected'}</strong></div>
        </div>
        <div className='myg__settings'>
            <label>Volatility market<select value={market} onChange={e => setMarket(e.target.value)} disabled={running}>{markets.map(item => <option key={item.symbol} value={item.symbol}>{item.display_name}</option>)}</select></label>
            <label>Stake per contract<input type='number' min='0.01' step='0.01' value={stake} onChange={e => setStake(e.target.value)} disabled={running}/></label>
            <label>Duration (ticks)<input type='number' min='1' max='10' step='1' value={duration} onChange={e => setDuration(e.target.value)} disabled={running}/></label>
            <label>Martingale multiplier<input type='number' min='1.01' max='100' step='0.01' value={multiplier} onChange={e => setMultiplier(e.target.value)} disabled={running}/></label>
            <label>Maximum recovery steps<input type='number' min='1' max='10' step='1' value={maxSteps} onChange={e => setMaxSteps(e.target.value)} disabled={running}/></label>
            <label>Take profit<input type='number' min='0' step='0.01' value={takeProfit} onChange={e => setTakeProfit(e.target.value)} disabled={running}/></label>
            <label>Stop loss<input type='number' min='0' step='0.01' value={stopLoss} onChange={e => setStopLoss(e.target.value)} disabled={running}/></label>
        </div>
        <div className='myg__actions'>
            <button type='button' className='myg__start' onClick={start} disabled={running || connectionStatus !== CONNECTION_STATUS.OPENED || !isAuthorized || !markets.length}>Start The Killers</button>
            <button type='button' className='myg__stop' onClick={stop} disabled={!running}>Stop</button>
            <button type='button' className='myg__reset' onClick={reset} disabled={running}>Reset stats</button>
            <button type='button' className='myg__refresh' onClick={() => void loadMarkets()} disabled={running}>Refresh markets</button>
        </div>
        <div className='myg__notice'>The Killers uses the existing Deriv App Builder WebSocket. It buys UNDER 5 and OVER 4 concurrently, then immediately follows the winning side with UNDER 8 or OVER 1. A losing second trade triggers UNDER 6 or OVER 3 recovery with your Martingale multiplier. One active sequence at a time; no artificial delay is added between settled trades. Test on a Deriv demo account first: rapid execution and Martingale can lose funds quickly.</div>
        <div className='myg__journal'><div className='myg__journal-title'><strong>The Killers Journal</strong><span>{logs.length} events</span></div><div className='myg__journal-lines' aria-live='polite'>{logs.length ? logs.map((line, i) => <div key={i}>{line}</div>) : <p>Bot activity will appear here.</p>}</div></div>
    </section>;
});

export default Killers;
