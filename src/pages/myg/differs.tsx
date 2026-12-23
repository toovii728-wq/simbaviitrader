import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api_base } from '@/external/bot-skeleton';
import { CONNECTION_STATUS } from '@/external/bot-skeleton/services/api/observables/connection-status-stream';
import { useStore } from '@/hooks/useStore';
import { useApiBase } from '@/hooks/useApiBase';

type Market = { symbol: string; name: string };
type Signal = { digit: number; percentage: number; trend: 'OVER' | 'UNDER' };
let differsReqId = 970000;

const request = (payload: Record<string, unknown>, timeout = 15000): Promise<any> =>
    new Promise((resolve, reject) => {
        const api = api_base.api;
        if (!api || api.connection?.readyState !== 1) return reject(new Error('Deriv WebSocket is not connected.'));
        const req_id = ++differsReqId;
        const sub = api.onMessage().subscribe((message: any) => {
            const data = message?.data ?? message;
            if (data?.req_id !== req_id) return;
            sub.unsubscribe();
            window.clearTimeout(timer);
            if (data.error) reject(new Error(data.error.message || 'Deriv request failed.'));
            else resolve(data);
        });
        const timer = window.setTimeout(() => {
            sub.unsubscribe();
            reject(new Error('Deriv request timed out.'));
        }, timeout);
        api.send({ ...payload, req_id });
    });

const getDigit = (quote: unknown, pipSize: unknown): number | null => {
    const value = Number(quote);
    if (!Number.isFinite(value)) return null;
    const pip = Number(pipSize);
    const decimals = Number.isInteger(pip) ? Math.max(0, Math.min(8, pip)) : 2;
    return Number(Number(value).toFixed(decimals).replace('.', '').slice(-1));
};

const waitForContract = (contractId: number): Promise<any> =>
    new Promise((resolve, reject) => {
        const api = api_base.api;
        if (!api) return reject(new Error('Deriv connection was lost.'));
        const req_id = ++differsReqId;
        const sub = api.onMessage().subscribe((message: any) => {
            const data = message?.data ?? message;
            if (data?.req_id === req_id && data.error) {
                sub.unsubscribe();
                window.clearTimeout(timer);
                reject(new Error(data.error.message || 'Could not monitor contract.'));
                return;
            }
            const contract = data?.proposal_open_contract;
            if (contract?.contract_id === contractId && contract.status && contract.status !== 'open') {
                sub.unsubscribe();
                window.clearTimeout(timer);
                resolve(contract);
            }
        });
        const timer = window.setTimeout(() => {
            sub.unsubscribe();
            reject(new Error('Timed out waiting for contract settlement. Check Deriv before restarting.'));
        }, 180000);
        api.send({ proposal_open_contract: 1, contract_id: contractId, subscribe: 1, req_id });
    });

const Differs = () => {
    const { client } = useStore();
    const { connectionStatus, isAuthorized } = useApiBase();
    const [markets, setMarkets] = useState<Market[]>([]);
    const [stake, setStake] = useState('1');
    const [duration, setDuration] = useState('1');
    const [multiplier, setMultiplier] = useState('2');
    const [maxSteps, setMaxSteps] = useState('5');
    const [takeProfit, setTakeProfit] = useState('10');
    const [stopLoss, setStopLoss] = useState('20');
    const [running, setRunning] = useState(false);
    const [status, setStatus] = useState('Ready');
    const [currentMarket, setCurrentMarket] = useState('');
    const [selectedDigit, setSelectedDigit] = useState<number | null>(null);
    const [selectedPercentage, setSelectedPercentage] = useState<number | null>(null);
    const [sessionPnl, setSessionPnl] = useState(0);
    const [logs, setLogs] = useState<string[]>([]);
    const runningRef = useRef(false);
    const pnlRef = useRef(0);
    const connected = connectionStatus === CONNECTION_STATUS.OPENED && isAuthorized && client.is_logged_in;

    const log = useCallback((message: string) => {
        setLogs(previous => [...previous.slice(-149), '[' + new Date().toLocaleTimeString() + '] ' + message]);
    }, []);

    const loadMarkets = useCallback(async () => {
        const api = api_base.api;
        if (!api || api.connection?.readyState !== 1) throw new Error('Connect your Deriv account first.');
        const active = await api_base.getActiveSymbols();
        const list = Array.isArray(active) ? active : [];
        const found = list.filter((item: any) => {
            const name = [item.display_name, item.symbol_display_name, item.underlying_symbol_display_name, item.market_display_name, item.submarket_display_name, item.subgroup_display_name].filter(Boolean).join(' ');
            const code = String(item.underlying_symbol || item.symbol || '');
            return /volatility/i.test(name) || /^(R_(10|15|25|30|50|70|75|90|100)|1HZ(10|15|25|30|50|75|100|150|250)V)$/.test(code);
        }).map((item: any) => ({
            symbol: String(item.underlying_symbol || item.symbol || ''),
            name: String(item.display_name || item.symbol_display_name || item.underlying_symbol_display_name || item.symbol || ''),
        })).filter((item: Market) => item.symbol);
        const unique = Array.from(new Map<string, Market>(found.map((item: Market) => [item.symbol, item] as [string, Market])).values());
        setMarkets(unique);
        log('Loaded ' + unique.length + ' Volatility markets, including available 1-second indices.');
        return unique;
    }, [log]);

    useEffect(() => {
        if (connected) void loadMarkets().catch(error => log(error instanceof Error ? error.message : String(error)));
    }, [connected, loadMarkets]);

    const trade = async (market: Market, contractType: 'DIGITDIFF' | 'DIGITOVER' | 'DIGITUNDER', barrier: number, amount: number, ticks: number) => {
        if (!client.currency) throw new Error('Deriv account currency is unavailable.');
        const proposal = await request({
            proposal: 1,
            amount,
            basis: 'stake',
            contract_type: contractType,
            currency: client.currency,
            duration: ticks,
            duration_unit: 't',
            barrier: String(barrier),
            underlying_symbol: market.symbol,
        });
        const offer = proposal?.proposal;
        if (!offer?.id || !Number.isFinite(Number(offer.ask_price)) || Number(offer.ask_price) <= 0) {
            throw new Error('Deriv did not return a valid ' + contractType + ' proposal for ' + market.symbol + '.');
        }
        const bought = await request({ buy: offer.id, price: Number(offer.ask_price) });
        const contractId = Number(bought?.buy?.contract_id);
        if (!contractId) throw new Error('Deriv did not return a contract ID.');
        log('BOUGHT ' + contractType + ' · ' + market.symbol + ' · barrier ' + barrier + ' · ' + ticks + ' tick(s) · stake ' + Number(offer.ask_price).toFixed(2));
        const result = await waitForContract(contractId);
        const profit = Number(result.profit || 0);
        pnlRef.current = Number((pnlRef.current + profit).toFixed(2));
        setSessionPnl(pnlRef.current);
        log((result.status || 'CONTRACT').toUpperCase() + ' · ' + contractType + ' barrier ' + barrier + ' · P/L ' + (profit >= 0 ? '+' : '') + profit.toFixed(2));
        return profit;
    };

    const waitForBestDigit = async (market: Market, seedDigits: number[], seedPrices: number[], pipSize: number): Promise<Signal> => {
        const api = api_base.api;
        if (!api || api.connection?.readyState !== 1) throw new Error('Deriv connection lost during live scan.');
        const recent = seedDigits.slice(-1000);
        const prices: number[] = seedPrices.slice(-30);
        let subscriptionId: string | number | undefined;
        let result: Signal | null = null;
        await new Promise<void>((resolve, reject) => {
            const req_id = ++differsReqId;
            let finished = false;
            const cleanup = () => {
                sub.unsubscribe();
                if (subscriptionId !== undefined) {
                    try { api.send({ forget: subscriptionId }); } catch { /* shared socket may close */ }
                }
            };
            const sub = api.onMessage().subscribe((message: any) => {
                const data = message?.data ?? message;
                if (data?.error && data?.req_id === req_id) {
                    if (data.error.code === 'AlreadySubscribed' || /already subscribed/i.test(data.error.message || '')) {
                        log('REUSING EXISTING DERIV LIVE TICK STREAM · ' + market.symbol);
                        return;
                    }
                    if (!finished) {
                        finished = true;
                        cleanup();
                        reject(new Error(data.error.message || 'Could not subscribe to live ticks.'));
                    }
                    return;
                }
                if (data?.req_id === req_id && data?.subscription?.id !== undefined) subscriptionId = data.subscription.id;
                const tick = data?.tick;
                if (!tick || tick.symbol !== market.symbol || !Number.isFinite(Number(tick.quote))) return;
                const digit = getDigit(tick.quote, tick.pip_size ?? pipSize);
                if (digit === null) return;
                recent.push(digit);
                if (recent.length > 1000) recent.shift();
                prices.push(Number(tick.quote));
                if (prices.length > 30) prices.shift();

                const counts = Array.from({ length: 10 }, (_, d) => ({ digit: d, percentage: recent.length ? recent.filter(value => value === d).length / recent.length * 100 : 0 }));
                const best = counts.filter(item => item.percentage >= 11.5).sort((a, b) => b.percentage - a.percentage || a.digit - b.digit)[0];
                if (best) {
                    setSelectedDigit(best.digit);
                    setSelectedPercentage(best.percentage);
                    if (digit === best.digit && !finished) {
                        const trend: 'OVER' | 'UNDER' = prices.length > 1 && prices[prices.length - 1] < prices[0] ? 'UNDER' : 'OVER';
                        result = { digit: best.digit, percentage: best.percentage, trend };
                        finished = true;
                        cleanup();
                        resolve();
                    }
                } else {
                    setSelectedDigit(null);
                    setSelectedPercentage(null);
                }
            });
            api.send({ ticks: market.symbol, subscribe: 1, req_id });
            const stopPoll = window.setInterval(() => {
                if (!runningRef.current && !finished) {
                    finished = true;
                    cleanup();
                    reject(new Error('Stopped by user.'));
                }
                if (finished) window.clearInterval(stopPoll);
            }, 250);
        });
        if (!result) throw new Error('No eligible digit trigger was detected.');
        return result;
    };

    const run = async () => {
        if (runningRef.current) return;
        if (!connected) { log('Log in to Deriv before starting Differs.'); return; }
        const base = Number(stake);
        const ticks = Number(duration);
        const mult = Number(multiplier);
        const steps = Number(maxSteps);
        const tp = Number(takeProfit) || 0;
        const sl = Number(stopLoss) || 0;
        if (!(base > 0) || !Number.isFinite(base)) { log('Enter a valid stake.'); return; }
        if (!Number.isInteger(ticks) || ticks < 1 || ticks > 10000) { log('Contract duration must be a whole number of ticks, at least 1.'); return; }
        if (!(mult > 1) || !Number.isFinite(mult)) { log('Martingale multiplier must be greater than 1.'); return; }
        if (!Number.isInteger(steps) || steps < 1 || steps > 20) { log('Maximum Martingale steps must be 1–20.'); return; }
        let available = markets;
        try { if (!available.length) available = await loadMarkets(); } catch (error) { log(error instanceof Error ? error.message : String(error)); return; }
        if (!available.length) { log('Deriv returned no Volatility markets.'); return; }

        runningRef.current = true;
        setRunning(true);
        setStatus('Scanning all Volatility markets');
        try {
            let index = 0;
            while (runningRef.current) {
                const market = available[index % available.length];
                index += 1;
                setCurrentMarket(market.name);
                setStatus('Loading 1,000-tick digit history');
                log('SCANNING · ' + market.name + ' · loading 1,000 recent ticks for digit percentages.');
                const history = await request({ ticks_history: market.symbol, count: 1000, end: 'latest', style: 'ticks' });
                const historyPrices: number[] = Array.isArray(history?.history?.prices) ? history.history.prices.map(Number) : [];
                const pip = Number(history?.pip_size ?? history?.history?.pip_size ?? 2);
                const historyDigits = historyPrices.map(price => getDigit(price, pip)).filter((digit): digit is number => digit !== null);
                if (historyDigits.length < 1000) {
                    log('SKIP · ' + market.symbol + ' · Deriv returned only ' + historyDigits.length + ' historical ticks.');
                    continue;
                }
                const percentages = Array.from({ length: 10 }, (_, digit) => ({ digit, percentage: historyDigits.filter(value => value === digit).length / historyDigits.length * 100 }));
                const eligible = percentages.filter(item => item.percentage >= 11.5).sort((a, b) => b.percentage - a.percentage || a.digit - b.digit)[0];
                if (!eligible) {
                    log('NO SIGNAL · ' + market.symbol + ' · no digit is at or above 11.5%; moving to next market.');
                    continue;
                }
                setSelectedDigit(eligible.digit);
                setSelectedPercentage(eligible.percentage);
                log('TOP ELIGIBLE DIGIT · ' + market.symbol + ' · digit ' + eligible.digit + ' at ' + eligible.percentage.toFixed(2) + '% (highest digit at or above 11.5%). Waiting for that digit to be touched.');
                setStatus('Waiting for selected digit');
                const signal = await waitForBestDigit(market, historyDigits, historyPrices, Number.isFinite(pip) ? pip : 2);
                if (!runningRef.current) break;
                log('DIGIT TOUCHED · ' + market.symbol + ' · DIGITDIFF ' + signal.digit + ' · ' + signal.percentage.toFixed(2) + '% · entry now.');
                setStatus('DIGITDIFF trade in progress');
                const differsProfit = await trade(market, 'DIGITDIFF', signal.digit, base, ticks);
                if (!runningRef.current) break;
                if (differsProfit > 0) {
                    log('DIFFERS WIN · scan the markets again; the same digit may qualify again.');
                } else {
                    const recoveryType = signal.trend === 'OVER' ? 'DIGITOVER' : 'DIGITUNDER';
                    const recoveryBarrier = signal.trend === 'OVER' ? 3 : 6;
                    log('DIFFERS LOSS · immediate same-market recovery using ' + (signal.trend === 'OVER' ? 'OVER 3' : 'UNDER 6') + ' based on recent live price direction.');
                    setStatus('Immediate recovery');
                    let recoveryProfit = await trade(market, recoveryType, recoveryBarrier, base, ticks);
                    let amount = base;
                    let step = 0;
                    while (runningRef.current && recoveryProfit <= 0 && step < steps) {
                        step += 1;
                        amount = Number((amount * mult).toFixed(2));
                        log('RECOVERY LOSS · Martingale step ' + step + '/' + steps + ' · next stake ' + amount.toFixed(2) + '.');
                        setStatus('Recovery Martingale');
                        recoveryProfit = await trade(market, recoveryType, recoveryBarrier, amount, ticks);
                    }
                    if (recoveryProfit > 0) log('RECOVERY WIN · returning to full market scan.');
                    else log('RECOVERY LIMIT REACHED · returning to full market scan.');
                }
                if (!runningRef.current) break;
                if ((tp > 0 && pnlRef.current >= tp) || (sl > 0 && pnlRef.current <= -sl)) {
                    log('TAKE PROFIT / STOP LOSS reached. Differs stopped.');
                    break;
                }
                setStatus('Moving to next market');
            }
        } catch (error) {
            if (runningRef.current) log(error instanceof Error ? error.message : 'Differs stopped because of a Deriv error.');
        } finally {
            runningRef.current = false;
            setRunning(false);
            setStatus('Stopped');
            log('Differs scanner stopped.');
        }
    };

    const stop = () => {
        runningRef.current = false;
        setStatus('Stopping');
        log('Stop requested. No new contract will be opened; any active contract will settle.');
    };

    const reset = () => {
        if (runningRef.current) return;
        pnlRef.current = 0;
        setSessionPnl(0);
        setSelectedDigit(null);
        setSelectedPercentage(null);
        setLogs([]);
    };

    return (
        <section className='myg__masterplan'>
            <div className='myg__masterplan-head'>
                <div><h3>Differs</h3><p>Automatic Volatility digit scanner · shared Deriv WebSocket</p></div>
                <span className={connected ? 'myg__connection myg__connection--online' : 'myg__connection'}><i />{connected ? 'Deriv connected' : 'Connect Deriv'}</span>
            </div>
            <div className='myg__masterplan-stats'>
                <div><small>Status</small><strong>{status}</strong></div>
                <div><small>Current market</small><strong>{currentMarket || '—'}</strong></div>
                <div><small>Session P/L</small><strong className={sessionPnl >= 0 ? 'myg__positive' : 'myg__negative'}>{sessionPnl >= 0 ? '+' : ''}{sessionPnl.toFixed(2)} {client.currency || ''}</strong></div>
            </div>
            <div className='myg__masterplan-grid'>
                <label>Stake<input type='number' min='0.01' step='0.01' value={stake} onChange={event => setStake(event.target.value)} disabled={running}/></label>
                <label>Differs / recovery duration (ticks)<input type='number' min='1' step='1' value={duration} onChange={event => setDuration(event.target.value)} disabled={running}/></label>
                <label>Martingale multiplier<input type='number' min='1.01' step='0.01' value={multiplier} onChange={event => setMultiplier(event.target.value)} disabled={running}/></label>
                <label>Maximum Martingale steps<input type='number' min='1' max='20' step='1' value={maxSteps} onChange={event => setMaxSteps(event.target.value)} disabled={running}/></label>
                <label>Take profit<input type='number' min='0' step='0.01' value={takeProfit} onChange={event => setTakeProfit(event.target.value)} disabled={running}/></label>
                <label>Stop loss<input type='number' min='0' step='0.01' value={stopLoss} onChange={event => setStopLoss(event.target.value)} disabled={running}/></label>
            </div>
            <div className='myg__masterplan-rules'>
                <strong>Strategy rules</strong>
                <p>Loads 1,000 recent ticks for each Volatility market and calculates the last-digit percentages. The highest digit at or above 11.5% is selected; if no digit qualifies, it scans the next market.</p>
                <p>When the selected digit is touched, it buys DIGITDIFF with that digit as the barrier. After a loss, it immediately recovers on the same market using Over 3 when recent prices are rising, or Under 6 when falling. Your Martingale multiplier and step limit apply after a recovery loss.</p>
                <p>After settlement it scans again, and the same digit can be selected again if it remains the highest qualifying digit. Only one contract is bought at a time. Trading involves risk; test on a demo account first.</p>
            </div>
            <div className='myg__actions'>
                <button type='button' className='myg__start' onClick={() => void run()} disabled={running || !connected}>Start Differs</button>
                <button type='button' className='myg__stop' onClick={stop} disabled={!running}>Stop</button>
                <button type='button' className='myg__reset' onClick={reset} disabled={running}>Reset stats</button>
            </div>
            <div className='myg__journal'>
                <div className='myg__journal-title'><strong>Differs Journal</strong><span>{logs.length} events · {markets.length} markets</span></div>
                <div className='myg__journal-lines' aria-live='polite'>{logs.length ? logs.map((line, index) => <div key={index}>{line}</div>) : <p>Differs scanner activity will appear here.</p>}</div>
            </div>
        </section>
    );
};

export default Differs;
