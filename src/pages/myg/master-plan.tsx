import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api_base } from '@/external/bot-skeleton';
import { CONNECTION_STATUS } from '@/external/bot-skeleton/services/api/observables/connection-status-stream';
import { useStore } from '@/hooks/useStore';
import { useApiBase } from '@/hooks/useApiBase';

type Market = { symbol: string; name: string };
type Setup = 'OVER' | 'UNDER';
let masterReqId = 940000;

const request = (payload: Record<string, unknown>, timeout = 15000): Promise<any> => new Promise((resolve, reject) => {
    const api = api_base.api;
    if (!api || api.connection?.readyState !== 1) return reject(new Error('Deriv WebSocket is not connected.'));
    const req_id = ++masterReqId;
    const sub = api.onMessage().subscribe((message: any) => {
        const data = message?.data ?? message;
        if (data?.req_id !== req_id) return;
        sub.unsubscribe();
        window.clearTimeout(timer);
        if (data.error) reject(new Error(data.error.message || 'Deriv request failed.'));
        else resolve(data);
    });
    const timer = window.setTimeout(() => { sub.unsubscribe(); reject(new Error('Deriv request timed out.')); }, timeout);
    api.send({ ...payload, req_id });
});

const getDigit = (quote: unknown, pipSize: unknown) => {
    const n = Number(quote);
    if (!Number.isFinite(n)) return null;
    const p = Number(pipSize);
    const decimals = Number.isInteger(p) ? Math.max(0, Math.min(8, p)) : 2;
    const fixed = n.toFixed(decimals);
    return Number(fixed.replace('.', '').slice(-1));
};

const waitContract = (contractId: number): Promise<any> => new Promise((resolve, reject) => {
    const api = api_base.api;
    if (!api) return reject(new Error('Deriv connection was lost.'));
    const req_id = ++masterReqId;
    const sub = api.onMessage().subscribe((message: any) => {
        const data = message?.data ?? message;
        if (data?.req_id === req_id && data.error) {
            sub.unsubscribe(); window.clearTimeout(timer);
            reject(new Error(data.error.message || 'Contract monitoring failed.'));
            return;
        }
        const c = data?.proposal_open_contract;
        if (c?.contract_id === contractId && c.status && c.status !== 'open') {
            sub.unsubscribe(); window.clearTimeout(timer); resolve(c);
        }
    });
    const timer = window.setTimeout(() => { sub.unsubscribe(); reject(new Error('Timed out waiting for contract settlement.')); }, 180000);
    api.send({ proposal_open_contract: 1, contract_id: contractId, subscribe: 1, req_id });
});

const MasterPlan: React.FC = () => {
    const { client } = useStore();
    const { connectionStatus, isAuthorized } = useApiBase();
    const [markets, setMarkets] = useState<Market[]>([]);
    const [stake, setStake] = useState('1');
    const [duration, setDuration] = useState('1');
    const [martingale, setMartingale] = useState('2');
    const [maxSteps, setMaxSteps] = useState('5');
    const [takeProfit, setTakeProfit] = useState('10');
    const [stopLoss, setStopLoss] = useState('20');
    const [running, setRunning] = useState(false);
    const [status, setStatus] = useState('Ready');
    const [currentMarket, setCurrentMarket] = useState('');
    const [logs, setLogs] = useState<string[]>([]);
    const [sessionPnl, setSessionPnl] = useState(0);
    const runningRef = useRef(false);
    const pnlRef = useRef(0);
    const activeSubRef = useRef<string | number | undefined>(undefined);

    const log = useCallback((s: string) => setLogs(prev => [...prev.slice(-149), '[' + new Date().toLocaleTimeString() + '] ' + s]), []);
    const connected = connectionStatus === CONNECTION_STATUS.OPENED && isAuthorized && client.is_logged_in;

    const loadMarkets = useCallback(async () => {
        const api = api_base.api;
        if (!api || api.connection?.readyState !== 1) throw new Error('Connect your Deriv account first.');
        const result = await api_base.getActiveSymbols();
        const list = Array.isArray(result) ? result : [];
        const found = list.filter((x: any) => {
            const name = [x.display_name, x.symbol_display_name, x.underlying_symbol_display_name, x.market_display_name, x.submarket_display_name, x.subgroup_display_name].filter(Boolean).join(' ');
            const code = String(x.underlying_symbol || x.symbol || '');
            return /volatility/i.test(name) || /jump/i.test(name) || /^(R_(10|15|25|30|50|75|100)|1HZ(10|15|25|30|50|75|100|150|250)V|JD\d+|J\d+)$/.test(code);
        }).map((x: any) => ({
            symbol: String(x.underlying_symbol || x.symbol || ''),
            name: String(x.display_name || x.symbol_display_name || x.underlying_symbol_display_name || x.symbol || '')
        })).filter((x: Market) => x.symbol);
        const unique = Array.from(new Map<string, Market>(found.map((x: Market) => [x.symbol, x] as [string, Market])).values());
        setMarkets(unique);
        log('Loaded ' + unique.length + ' Volatility / Jump markets from Deriv.');
        return unique;
    }, [log]);

    useEffect(() => {
        if (connected) void loadMarkets().catch(e => log(e instanceof Error ? e.message : String(e)));
    }, [connected, loadMarkets]);

    const cleanupTickSub = () => {
        const api = api_base.api;
        if (activeSubRef.current !== undefined && api) {
            try { api.send({ forget: activeSubRef.current }); } catch { /* socket may be closed */ }
            activeSubRef.current = undefined;
        }
    };

    const waitForPattern = async (market: Market, setup: Setup, seed: number[], historyPipSize: number): Promise<void> => {
        const api = api_base.api;
        if (!api || api.connection?.readyState !== 1) throw new Error('Deriv connection lost during scan.');
        const recent = seed.slice(-1000);
        let streak = 0;
        let subId: string | number | undefined;
        await new Promise<void>((resolve, reject) => {
            const req_id = ++masterReqId;
            let finished = false;
            const sub = api.onMessage().subscribe((message: any) => {
                const data = message?.data ?? message;
                if (data?.error && data?.req_id === req_id) {
                    // The main Deriv app may already own a live tick subscription for this symbol.
                    // Keep listening to the shared WebSocket stream instead of failing or replacing it.
                    if (data.error.code === 'AlreadySubscribed' || /already subscribed/i.test(data.error.message || '')) {
                        log('REUSING EXISTING LIVE TICK STREAM · ' + market.symbol + '.');
                        return;
                    }
                    if (!finished) { finished = true; sub.unsubscribe(); reject(new Error(data.error.message || 'Tick subscription failed.')); }
                    return;
                }
                if (data?.req_id === req_id && data?.subscription?.id !== undefined) {
                    subId = data.subscription.id; activeSubRef.current = subId;
                }
                const tick = data?.tick;
                if (!tick || tick.symbol !== market.symbol) return;
                const digit = getDigit(tick.quote, tick.pip_size ?? historyPipSize);
                if (digit === null) return;
                recent.push(digit);
                if (recent.length > 1000) recent.shift();
                const count = recent.filter(d => setup === 'OVER' ? d >= 3 : d <= 6).length;
                const pct = count / recent.length * 100;
                const eligible = recent.length === 1000 && pct >= 74;
                const trigger = setup === 'OVER' ? digit <= 2 : digit >= 7;
                streak = trigger ? streak + 1 : 0;
                if (eligible && streak >= 4 && !finished) {
                    finished = true;
                    sub.unsubscribe();
                    resolve();
                }
            });
            api.send({ ticks: market.symbol, subscribe: 1, req_id });
            const pollStop = window.setInterval(() => {
                if (!runningRef.current && !finished) {
                    finished = true; sub.unsubscribe();
                    if (subId !== undefined) { try { api.send({ forget: subId }); } catch { /* ignore */ } }
                    reject(new Error('Stopped by user.'));
                    window.clearInterval(pollStop);
                }
                if (finished) window.clearInterval(pollStop);
            }, 250);
        });
        cleanupTickSub();
    };

    const trade = async (market: Market, setup: Setup, barrier: number, amount: number): Promise<number> => {
        if (!client.currency) throw new Error('Deriv account currency is unavailable.');
        const contractType = setup === 'OVER' ? 'DIGITOVER' : 'DIGITUNDER';
        let proposal: any;
        try {
            proposal = await request({
                proposal: 1, amount, basis: 'stake', contract_type: contractType,
                currency: client.currency, duration: Number(duration), duration_unit: 't',
                barrier: String(barrier), underlying_symbol: market.symbol
            });
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            if (/not offered for this duration|duration/i.test(message)) {
                throw new Error(market.symbol + ' does not offer ' + contractType + ' for ' + duration + ' tick(s). Choose another duration or skip this market. Deriv validates each market/contract combination.');
            }
            throw error;
        }
        const p = proposal?.proposal;
        if (!p?.id || !Number.isFinite(Number(p.ask_price)) || Number(p.ask_price) <= 0) {
            throw new Error('Deriv did not return a valid ' + contractType + ' proposal for ' + market.symbol + '.');
        }
        const bought = await request({ buy: p.id, price: Number(p.ask_price) });
        const id = Number(bought?.buy?.contract_id);
        if (!id) throw new Error('Deriv did not return a contract ID.');
        log('BOUGHT ' + contractType + ' barrier ' + barrier + ' · ' + market.symbol + ' · stake ' + Number(p.ask_price).toFixed(2));
        const result = await waitContract(id);
        const profit = Number(result.profit || 0);
        pnlRef.current = Number((pnlRef.current + profit).toFixed(2));
        setSessionPnl(pnlRef.current);
        log((result.status || 'CONTRACT').toUpperCase() + ' · ' + contractType + ' · ' + market.symbol + ' · P/L ' + (profit >= 0 ? '+' : '') + profit.toFixed(2));
        return profit;
    };

    const run = async () => {
        if (runningRef.current) return;
        if (!connected) { log('Log in to Deriv before starting MasterPlan.'); return; }
        const base = Number(stake), mult = Number(martingale), steps = Number(maxSteps), ticks = Number(duration);
        if (!(base > 0) || !Number.isFinite(base)) { log('Enter a valid stake.'); return; }
        if (!(mult > 1) || !Number.isFinite(mult)) { log('Martingale multiplier must be greater than 1.'); return; }
        if (!Number.isInteger(steps) || steps < 1 || steps > 20) { log('Maximum Martingale steps must be 1–20.'); return; }
        if (!Number.isInteger(ticks) || ticks < 1 || ticks > 10000) { log('Enter a whole-number contract duration of at least 1 tick.'); return; }
        let available = markets;
        try { if (!available.length) available = await loadMarkets(); } catch (e) { log(e instanceof Error ? e.message : String(e)); return; }
        if (!available.length) { log('No supported Volatility / Jump markets were returned by Deriv.'); return; }
        runningRef.current = true; setRunning(true); setStatus('Scanning markets');
        try {
            let index = 0;
            while (runningRef.current) {
                const market = available[index % available.length];
                index += 1;
                setCurrentMarket(market.name); setStatus('Loading 1,000-tick history');
                log('SCANNING · ' + market.name + ' · retrieving last 1,000 ticks.');
                const hist = await request({ ticks_history: market.symbol, count: 1000, end: 'latest', style: 'ticks' });
                const prices: number[] = Array.isArray(hist?.history?.prices) ? hist.history.prices : [];
                const pip = hist?.pip_size ?? hist?.history?.pip_size ?? 2;
                const digits = prices.map(price => getDigit(price, pip)).filter((d: number | null): d is number => d !== null);
                if (digits.length < 1000) { log('SKIP · ' + market.symbol + ' · Deriv returned only ' + digits.length + ' historical ticks.'); continue; }
                let setup: Setup | null = null;
                const overPct = digits.filter(d => d >= 3).length / 1000 * 100;
                const underPct = digits.filter(d => d <= 6).length / 1000 * 100;
                if (overPct >= 74) setup = 'OVER';
                else if (underPct >= 74) setup = 'UNDER';
                if (!setup) { log('NO SETUP · ' + market.symbol + ' · Over2 group ' + overPct.toFixed(1) + '% · Under7 group ' + underPct.toFixed(1) + '%'); continue; }
                log('ELIGIBLE · ' + market.symbol + ' · ' + (setup === 'OVER' ? 'digits 3–9 = ' + overPct.toFixed(1) + '%' : 'digits 1–6 = ' + underPct.toFixed(1) + '%') + ' · waiting for four consecutive trigger digits.');
                setStatus('Waiting for 4-digit trigger');
                try { await waitForPattern(market, setup, digits, Number(pip) || 2); }
                catch (e) { if (!runningRef.current) break; throw e; }
                if (!runningRef.current) break;
                const firstBarrier = setup === 'OVER' ? 2 : 7;
                const recoveryBarrier = setup === 'OVER' ? 3 : 6;
                log('TRIGGER CONFIRMED · ' + market.symbol + ' · ' + setup + ' · entering now.');
                let amount = base;
                let lossCount = 0;
                let barrier = firstBarrier;
                let isRecovery = false;
                while (runningRef.current) {
                    setStatus(isRecovery ? 'Recovery / Martingale' : 'Trade in progress');
                    const profit = await trade(market, setup, barrier, amount);
                    if (profit > 0) {
                        log('WIN · stopping this market and moving to the next market.');
                        break;
                    }
                    if (!isRecovery) {
                        isRecovery = true; barrier = recoveryBarrier; amount = base;
                        log('FIRST LOSS · immediate recovery on same market ' + market.symbol + ' · ' + (setup === 'OVER' ? 'OVER 3' : 'UNDER 6') + '.');
                        continue;
                    }
                    lossCount += 1;
                    if (lossCount > steps) {
                        log('MARTINGALE LIMIT REACHED · moving to next market without another trade.');
                        break;
                    }
                    amount = Number((amount * mult).toFixed(2));
                    log('RECOVERY LOSS · Martingale step ' + lossCount + '/' + steps + ' · next stake ' + amount.toFixed(2) + ' · same market ' + market.symbol + '.');
                }
                if (!runningRef.current) break;
                const tp = Number(takeProfit) || 0, sl = Number(stopLoss) || 0;
                if ((tp > 0 && pnlRef.current >= tp) || (sl > 0 && pnlRef.current <= -sl)) {
                    log('TAKE PROFIT / STOP LOSS reached. MasterPlan stopped.'); break;
                }
                setStatus('Moving to next market');
            }
        } catch (e) {
            log(e instanceof Error ? e.message : 'MasterPlan stopped due to a Deriv error.');
        } finally {
            cleanupTickSub(); runningRef.current = false; setRunning(false); setStatus('Stopped');
            log('MasterPlan stopped.');
        }
    };

    const stop = () => { runningRef.current = false; cleanupTickSub(); setStatus('Stopping'); log('Stop requested. An open contract will still settle before another trade is submitted.'); };

    return <section className="myg__masterplan">
        <div className="myg__masterplan-head"><div><h3>MasterPlan</h3><p>Automatic Volatility &amp; Jump market scanner · existing Deriv WebSocket</p></div><span className={connected ? 'myg__connection myg__connection--online' : 'myg__connection'}><i />{connected ? 'Deriv connected' : 'Connect Deriv'}</span></div>
        <div className="myg__masterplan-stats"><div><small>Status</small><strong>{status}</strong></div><div><small>Current market</small><strong>{currentMarket || '—'}</strong></div><div><small>Session P/L</small><strong className={sessionPnl >= 0 ? 'myg__positive' : 'myg__negative'}>{sessionPnl >= 0 ? '+' : ''}{sessionPnl.toFixed(2)} {client.currency || ''}</strong></div></div>
        <div className="myg__masterplan-grid">
            <label>Stake<input type="number" min="0.01" step="0.01" value={stake} onChange={e => setStake(e.target.value)} disabled={running}/></label>
            <label>Contract duration (ticks)<input type="number" min="1" step="1" value={duration} onChange={e => setDuration(e.target.value)} disabled={running}/></label>
            <label>Martingale multiplier (you set)<input type="number" min="1.01" step="0.01" value={martingale} onChange={e => setMartingale(e.target.value)} disabled={running}/></label>
            <label>Maximum Martingale steps<input type="number" min="1" max="20" step="1" value={maxSteps} onChange={e => setMaxSteps(e.target.value)} disabled={running}/></label>
            <label>Take profit<input type="number" min="0" step="0.01" value={takeProfit} onChange={e => setTakeProfit(e.target.value)} disabled={running}/></label>
            <label>Stop loss<input type="number" min="0" step="0.01" value={stopLoss} onChange={e => setStopLoss(e.target.value)} disabled={running}/></label>
        </div>
        <div className="myg__masterplan-rules"><strong>Strategy rules</strong><p>1,000-tick reference window · 74% eligibility threshold.</p><p><b>Over 2:</b> digits 3–9 ≥ 74%, then four consecutive digits 0–2; first trade Over 2, immediate same-market recovery Over 3.</p><p><b>Under 7:</b> digits 1–6 ≥ 74%, then four consecutive digits 7–9; first trade Under 7, immediate same-market recovery Under 6.</p><p>After recovery losses, your Martingale multiplier and step limit apply. A win ends trading on that market and scanning moves on. No strategy guarantees profit; test on demo first.</p></div>
        <div className="myg__actions"><button type="button" className="myg__start" onClick={() => void run()} disabled={running || !connected}>Start MasterPlan</button><button type="button" className="myg__stop" onClick={stop} disabled={!running}>Stop</button></div>
        <div className="myg__journal"><div className="myg__journal-title"><strong>MasterPlan Journal</strong><span>{logs.length} events · {markets.length} markets</span></div><div className="myg__journal-lines" aria-live="polite">{logs.length ? logs.map((line, i) => <div key={i}>{line}</div>) : <p>Scanner activity will appear here.</p>}</div></div>
    </section>;
};

export default MasterPlan;
