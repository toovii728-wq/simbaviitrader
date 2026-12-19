import React, { useCallback, useEffect, useRef, useState } from 'react';
import { observer } from 'mobx-react-lite';
import { api_base } from '@/external/bot-skeleton';
import { CONNECTION_STATUS } from '@/external/bot-skeleton/services/api/observables/connection-status-stream';
import { useStore } from '@/hooks/useStore';
import { useApiBase } from '@/hooks/useApiBase';
import './myg.scss';

type VolatilitySymbol = { symbol: string; display_name: string };
let nextRequestId = 810000;

const DURATION_TICKS = 5;

const sendRequest = (payload: Record<string, unknown>, timeoutMs = 15000): Promise<any> =>
    new Promise((resolve, reject) => {
        const api = api_base.api;
        if (!api) {
            reject(new Error('Deriv connection is not ready.'));
            return;
        }
        const req_id = ++nextRequestId;
        const subscription = api.onMessage().subscribe((message: any) => {
            const data = message?.data ?? message;
            if (data?.req_id !== req_id) return;
            subscription.unsubscribe();
            window.clearTimeout(timer);
            if (data.error) reject(new Error(data.error.message || 'Deriv request failed.'));
            else resolve(data);
        });
        const timer = window.setTimeout(() => {
            subscription.unsubscribe();
            reject(new Error('Deriv request timed out. Please try again.'));
        }, timeoutMs);
        api.send({ ...payload, req_id });
    });

const waitForContract = (contractId: number): Promise<any> =>
    new Promise((resolve, reject) => {
        const api = api_base.api;
        if (!api) {
            reject(new Error('Deriv connection was lost.'));
            return;
        }
        const req_id = ++nextRequestId;
        const subscription = api.onMessage().subscribe((message: ApiMessage) => {
            const data = message?.data ?? message;
            if (data?.error && data?.req_id === req_id) {
                subscription.unsubscribe();
                window.clearTimeout(timer);
                reject(new Error(data.error.message || 'Could not monitor contract.'));
                return;
            }
            const contract = data?.proposal_open_contract;
            if (contract?.contract_id !== contractId) return;
            if (contract.status && contract.status !== 'open') {
                subscription.unsubscribe();
                window.clearTimeout(timer);
                resolve(contract);
            }
        });
        const timer = window.setTimeout(() => {
            subscription.unsubscribe();
            reject(new Error('Timed out waiting for the contract result. Check Deriv statement before restarting.'));
        }, 120000);
        api.send({ proposal_open_contract: 1, contract_id: contractId, subscribe: 1, req_id });
    });

const Myg = observer(() => {
    const { client } = useStore();
    const { connectionStatus, isAuthorized } = useApiBase();
    const [symbols, setSymbols] = useState<VolatilitySymbol[]>([]);
    const [symbolsLoading, setSymbolsLoading] = useState(false);
    const [symbolsError, setSymbolsError] = useState('');
    const [market, setMarket] = useState('R_100');
    const [stake, setStake] = useState('1');
    const [highPred, setHighPred] = useState('1');
    const [lowPred, setLowPred] = useState('1');
    const [highPredType, setHighPredType] = useState<'TICKHIGH' | 'TICKLOW'>('TICKHIGH');
    const [lowPredType, setLowPredType] = useState<'TICKHIGH' | 'TICKLOW'>('TICKLOW');
    const [mode, setMode] = useState<'once' | 'loop'>('once');
    const [takeProfit, setTakeProfit] = useState('10');
    const [stopLoss, setStopLoss] = useState('20');
    const [running, setRunning] = useState(false);
    const [pairs, setPairs] = useState(0);
    const pairsRef = useRef(0);
    const [pnl, setPnl] = useState(0);
    const [logs, setLogs] = useState<string[]>([]);
    const runningRef = useRef(false);
    const pnlRef = useRef(0);

    const addLog = useCallback((message: string) => {
        setLogs(previous => [...previous.slice(-99), `[${new Date().toLocaleTimeString()}] ${message}`]);
    }, []);

    const loadSymbols = useCallback(async () => {
        setSymbolsLoading(true);
        setSymbolsError('');
        try {
            // Reuse App Builder's existing Deriv API connection and its native
            // active-symbols request handler. Do not open a second WebSocket.
            const api = api_base.api;
            if (!api || api.connection?.readyState !== 1 || connectionStatus !== CONNECTION_STATUS.OPENED) {
                throw new Error('Deriv WebSocket is offline. Reconnect your Deriv account, then refresh indices.');
            }

            const activeSymbols = await api_base.getActiveSymbols();
            const allSymbols = Array.isArray(activeSymbols) ? activeSymbols : [];
            const volatilityOrder = [
                /volatility\\s*15(?!\\d)/i,
                /volatility\\s*10(?!\\d)/i,
                /volatility\\s*25(?!\\d)/i,
                /volatility\\s*30(?!\\d)/i,
                /volatility\\s*50(?!\\d)/i,
                /volatility\\s*70(?!\\d)/i,
                /volatility\\s*75(?!\\d)/i,
                /volatility\\s*90(?!\\d)/i,
                /volatility\\s*100(?!\\d)/i,
                /volatility\\s*\\d+\\s*\\(\\s*1s\\s*\\)/i,
            ];
            const volatility = allSymbols
                .filter(item => {
                    const name = [
                        item.display_name,
                        item.symbol_display_name,
                        item.underlying_symbol_display_name,
                        item.market_display_name,
                        item.submarket_display_name,
                        item.subgroup_display_name,
                    ].filter(Boolean).join(' ');
                    const symbolCode = item.underlying_symbol || item.symbol || '';
                    const knownVolatilitySymbol = /^(R_(10|15|25|30|50|70|75|90|100)|1HZ(10|15|25|30|50|75|100|150|250)V)$/.test(symbolCode);
                    return /volatility/i.test(name) || knownVolatilitySymbol;
                })
                .map(item => ({
                    symbol: item.underlying_symbol || item.symbol,
                    display_name: item.display_name || item.symbol_display_name || item.underlying_symbol_display_name || item.symbol,
                }))
                .filter(item => Boolean(item.symbol))
                .sort((a, b) => {
                    const aIndex = volatilityOrder.findIndex(pattern => pattern.test(a.display_name));
                    const bIndex = volatilityOrder.findIndex(pattern => pattern.test(b.display_name));
                    if (aIndex !== -1 || bIndex !== -1) {
                        if (aIndex === -1) return 1;
                        if (bIndex === -1) return -1;
                        if (aIndex !== bIndex) return aIndex - bIndex;
                    }
                    return a.display_name.localeCompare(b.display_name);
                });

            setSymbols(volatility);
            if (volatility.length) {
                setMarket(current => volatility.some(item => item.symbol === current)
                    ? current
                    : (volatility.find(item => item.symbol === 'R_100')?.symbol || volatility[0].symbol));
                addLog(`Loaded ${volatility.length} Volatility indices from Deriv.`);
            } else {
                setSymbolsError('Deriv connection is online, but its active-symbols response contained no matching Volatility indices. Check the returned markets and refresh.');
                addLog(`Deriv active-symbols request succeeded but returned no matching Volatility indices (${allSymbols.length} symbols received).`);
            }
        } catch (error) {
            const message = error instanceof Error ? error.message : 'Could not load Volatility indices.';
            setSymbolsError(message);
            addLog(message);
        } finally {
            setSymbolsLoading(false);
        }
    }, [addLog, connectionStatus]);

    useEffect(() => {
        if (connectionStatus === CONNECTION_STATUS.OPENED && api_base.api) void loadSymbols();
    }, [connectionStatus, loadSymbols]);

    const runPair = async () => {
        const amount = Number(stake);
        const highTick = Number(highPred);
        const lowTick = Number(lowPred);
        if (!Number.isFinite(amount) || amount <= 0) throw new Error('Enter a valid stake amount.');
        if (!Number.isInteger(highTick) || highTick < 1 || highTick > DURATION_TICKS) throw new Error('High Tick prediction must be between 1 and 5.');
        if (!Number.isInteger(lowTick) || lowTick < 1 || lowTick > DURATION_TICKS) throw new Error('Low Tick prediction must be between 1 and 5.');
        if (!market) throw new Error('Select a Volatility index first.');
        if (!client.currency) throw new Error('Your Deriv account currency is not available. Reconnect your account.');

        const pairNumber = ++pairsRef.current;
        setPairs(pairNumber);
        addLog(`PAIR #${pairNumber} · ${market} · requesting ${highPredType} (tick ${highTick}) and ${lowPredType} (tick ${lowTick})`);

        const proposalRequests = [
            { contractType: highPredType, selectedTick: highTick },
            { contractType: lowPredType, selectedTick: lowTick },
        ];
        const proposals = await Promise.all(proposalRequests.map(({ contractType, selectedTick }) =>
            sendRequest({
                proposal: 1,
                amount,
                basis: 'stake',
                contract_type: contractType,
                currency: client.currency,
                duration: DURATION_TICKS,
                duration_unit: 't',
                selected_tick: selectedTick,
                underlying_symbol: market,
            })
        ));
        const proposalIds = proposals.map((response, index) => {
            const proposalId = response?.proposal?.id;
            if (!proposalId) throw new Error(`Deriv did not return a ${proposalRequests[index].contractType} price proposal.`);
            return proposalId;
        });

        // Wait for both quotes before sending either buy request, so the pair is entered as closely together as possible.
        const purchases = await Promise.all(proposalIds.map(proposalId =>
            sendRequest({ buy: proposalId, price: amount })
        ));
        const contractIds = purchases.map((response, index) => {
            const contractId = response?.buy?.contract_id;
            if (!contractId) throw new Error(`Deriv did not return a ${proposalRequests[index].contractType} contract ID.`);
            addLog(`BOUGHT ${proposalRequests[index].contractType} · ${market} · predicted tick ${proposalRequests[index].selectedTick} · contract #${contractId}`);
            return Number(contractId);
        });

        const results = await Promise.all(contractIds.map(contractId => waitForContract(contractId)));
        const pairProfit = results.reduce((sum, contract) => sum + Number(contract.profit || 0), 0);
        pnlRef.current = Number((pnlRef.current + pairProfit).toFixed(2));
        setPnl(pnlRef.current);
        results.forEach((contract, index) => {
            const type = proposalRequests[index].contractType;
            addLog(`${type} ${contract.status?.toUpperCase() || 'SETTLED'} · ${Number(contract.profit || 0) >= 0 ? '+' : ''}${Number(contract.profit || 0).toFixed(2)} ${client.currency}`);
        });
        addLog(`PAIR #${pairNumber} RESULT · ${pairProfit >= 0 ? '+' : ''}${pairProfit.toFixed(2)} ${client.currency} · SESSION P/L ${pnlRef.current.toFixed(2)}`);
        return pnlRef.current;
    };

    const start = async () => {
        if (runningRef.current) return;
        if (connectionStatus !== CONNECTION_STATUS.OPENED || !isAuthorized || !client.is_logged_in) {
            addLog('Log in to Deriv and wait for the account connection before starting MYG.');
            return;
        }
        runningRef.current = true;
        setRunning(true);
        addLog(`MYG started · ${mode === 'loop' ? 'Repeat mode' : 'One pair'} · ${market}`);
        try {
            do {
                const total = await runPair();
                const tp = Number(takeProfit) || 0;
                const sl = Number(stopLoss) || 0;
                if ((tp > 0 && total >= tp) || (sl > 0 && total <= -sl)) {
                    addLog('Take-profit / stop-loss limit reached. MYG stopped.');
                    break;
                }
            } while (runningRef.current && mode === 'loop');
        } catch (error) {
            addLog(error instanceof Error ? error.message : 'MYG stopped because of a Deriv error.');
        } finally {
            runningRef.current = false;
            setRunning(false);
            addLog('MYG stopped.');
        }
    };

    const stop = () => {
        runningRef.current = false;
        setRunning(false);
        addLog('Stop requested. MYG will not open another pair; any active Deriv contracts will continue to settle.');
    };

    const resetStats = () => {
        if (runningRef.current) return;
        pairsRef.current = 0;
        setPairs(0);
        pnlRef.current = 0;
        setPnl(0);
        setLogs([]);
    };

    const connected = connectionStatus === 'opened' && isAuthorized && client.is_logged_in;

    return (
        <section className='myg'>
            <header className='myg__header'>
                <div>
                    <h2>MYG</h2>
                    <p>Deriv Highest / Lowest Tick · 5 ticks per contract</p>
                </div>
                <span className={connected ? 'myg__connection myg__connection--online' : 'myg__connection'}>
                    <i /> {connected ? 'Deriv connected' : 'Connect Deriv account'}
                </span>
            </header>

            <div className='myg__stats'>
                <div><span>Pairs</span><strong>{pairs}</strong></div>
                <div><span>Session P/L</span><strong className={pnl >= 0 ? 'myg__positive' : 'myg__negative'}>{pnl >= 0 ? '+' : ''}{pnl.toFixed(2)} {client.currency || ''}</strong></div>
                <div><span>Contract duration</span><strong>5 ticks</strong></div>
            </div>

            <div className='myg__settings'>
                <label>Volatility index
                    <select value={market} onChange={event => setMarket(event.target.value)} disabled={running || symbolsLoading || !symbols.length}>
                        {symbols.length ? symbols.map(item => <option key={item.symbol} value={item.symbol}>{item.display_name}</option>) : <option value=''>No Volatility indices loaded</option>}
                    </select>
                    <button type='button' className='myg__refresh' onClick={() => void loadSymbols()} disabled={symbolsLoading || connectionStatus !== CONNECTION_STATUS.OPENED}>
                        {symbolsLoading ? 'Loading indices…' : 'Refresh indices'}
                    </button>
                    {symbolsError && <small className='myg__symbol-error'>{symbolsError}</small>}
                </label>
                <label>Stake per contract
                    <input type='number' min='0.01' step='0.01' value={stake} onChange={event => setStake(event.target.value)} disabled={running} />
                </label>
                <label>High Prediction contract
                    <select value={highPredType} onChange={event => setHighPredType(event.target.value as 'TICKHIGH' | 'TICKLOW')} disabled={running}>
                        <option value='TICKHIGH'>High Tick</option>
                        <option value='TICKLOW'>Low Tick</option>
                    </select>
                </label>
                <label>High prediction tick (1–5)
                    <select value={highPred} onChange={event => setHighPred(event.target.value)} disabled={running}>
                        {[1, 2, 3, 4, 5].map(value => <option key={value} value={value}>{value}</option>)}
                    </select>
                </label>
                <label>Low Prediction contract
                    <select value={lowPredType} onChange={event => setLowPredType(event.target.value as 'TICKHIGH' | 'TICKLOW')} disabled={running}>
                        <option value='TICKLOW'>Low Tick</option>
                        <option value='TICKHIGH'>High Tick</option>
                    </select>
                </label>
                <label>Low prediction tick (1–5)
                    <select value={lowPred} onChange={event => setLowPred(event.target.value)} disabled={running}>
                        {[1, 2, 3, 4, 5].map(value => <option key={value} value={value}>{value}</option>)}
                    </select>
                </label>
                <label>Run mode
                    <select value={mode} onChange={event => setMode(event.target.value as 'once' | 'loop')} disabled={running}>
                        <option value='once'>One pair</option>
                        <option value='loop'>Repeat pairs</option>
                    </select>
                </label>
                <label>Take profit (account currency)
                    <input type='number' min='0' step='0.01' value={takeProfit} onChange={event => setTakeProfit(event.target.value)} disabled={running} />
                </label>
                <label>Stop loss (account currency)
                    <input type='number' min='0' step='0.01' value={stopLoss} onChange={event => setStopLoss(event.target.value)} disabled={running} />
                </label>
            </div>

            <div className='myg__actions'>
                <button type='button' className='myg__start' onClick={start} disabled={running || !connected || !symbols.length}>Start MYG</button>
                <button type='button' className='myg__stop' onClick={stop} disabled={!running}>Stop</button>
                <button type='button' className='myg__reset' onClick={resetStats} disabled={running}>Reset stats</button>
            </div>

            <div className='myg__notice'>
                MYG places two real Deriv contracts for each pair using the contract types selected above. You can choose High Tick or Low Tick independently for either prediction row. Stop prevents the next pair; it does not automatically cancel contracts already bought. Test on a demo account first.
            </div>

            <div className='myg__journal'>
                <div className='myg__journal-title'><strong>MYG Journal</strong><span>{logs.length} events</span></div>
                <div className='myg__journal-lines' aria-live='polite'>
                    {logs.length ? logs.map((line, index) => <div key={index}>{line}</div>) : <p>MYG activity will appear here.</p>}
                </div>
            </div>
        </section>
    );
});

export default Myg;
