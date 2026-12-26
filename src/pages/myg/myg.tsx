import React, { useCallback, useEffect, useRef, useState } from 'react';
import { observer } from 'mobx-react-lite';
import { api_base } from '@/external/bot-skeleton';
import { CONNECTION_STATUS } from '@/external/bot-skeleton/services/api/observables/connection-status-stream';
import { useStore } from '@/hooks/useStore';
import { useApiBase } from '@/hooks/useApiBase';
import './myg.scss';
import MasterPlan from './master-plan';
import Differs from './differs';
import Killers from './killers';

type VolatilitySymbol = { symbol: string; display_name: string };
let nextRequestId = 810000;

const DURATION_TICKS = 5;

type HighPayoutConfig = { offset: number; sideDir: '+' | '-'; duration: number };
type HighPayoutLeg = { market: string; side: 'HIGHER' | 'LOWER'; entryPrice: number; barrier: string; duration: number; duration_unit: 't'; stake: number };

// Build the two independently configured relative-barrier contracts.
// payoutMult is converted to a requested payout amount in the Deriv proposal.
const buildHighPayoutJamaaPair = (
    entryPrice: number,
    market = 'R_100',
    stake = 2,
    highCfg: HighPayoutConfig = { offset: 1.5, sideDir: '+', duration: 5 },
    lowCfg: HighPayoutConfig = { offset: 1.5, sideDir: '-', duration: 5 }
): HighPayoutLeg[] => {
    const base = Number(entryPrice);
    const decimals = Math.min(6, (String(entryPrice).split('.')[1] || '').length || 2);
    const safeStake = Math.max(0.35, Number(stake) || 2);
    const fmtBarrier = (cfg: HighPayoutConfig) => {
        const off = Math.abs(Number(cfg.offset) || 0).toFixed(decimals);
        const sign = cfg.sideDir === '-' ? '-' : '+';
        return `${sign}${off}`;
    };
    return [
        { market, side: 'HIGHER', entryPrice: base, barrier: fmtBarrier(highCfg), duration: highCfg.duration, duration_unit: 't', stake: safeStake },
        { market, side: 'LOWER', entryPrice: base, barrier: fmtBarrier(lowCfg), duration: lowCfg.duration, duration_unit: 't', stake: safeStake },
    ];
};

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
            if (data.error) reject(new Error(`${data.error.code ? `[${data.error.code}] ` : ''}${data.error.message || 'Deriv request failed.'}`));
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


const waitForDigitTrigger = (symbol: string, triggerDigits: number[]): Promise<number> =>
    new Promise((resolve, reject) => {
        const api = api_base.api;
        if (!api || api.connection?.readyState !== 1) {
            reject(new Error('Deriv connection is not ready while waiting for the entry trigger.'));
            return;
        }
        const req_id = ++nextRequestId;
        let subscriptionId: string | number | undefined;
        let settled = false;
        const cleanup = () => {
            subscription.unsubscribe();
            if (subscriptionId !== undefined) {
                try { api.send({ forget: subscriptionId }); } catch { /* connection may already be closed */ }
            }
        };
        const finish = (digit: number) => {
            if (settled) return;
            settled = true;
            cleanup();
            resolve(digit);
        };
        const subscription = api.onMessage().subscribe((message: any) => {
            const data = message?.data ?? message;
            if (data?.error && data?.req_id === req_id) {
                if (settled) return;
                settled = true;
                cleanup();
                reject(new Error(data.error.message || 'Could not subscribe to live ticks for the entry trigger.'));
                return;
            }
            if (data?.req_id === req_id && data?.subscription?.id !== undefined) {
                subscriptionId = data.subscription.id;
            }
            const tick = data?.tick;
            if (!tick || tick.symbol !== symbol || !Number.isFinite(Number(tick.quote))) return;
            if (data?.subscription?.id !== undefined) subscriptionId = data.subscription.id;
            const pipSize = Number.isInteger(Number(tick.pip_size)) ? Number(tick.pip_size) : 2;
            const quoteText = Number(tick.quote).toFixed(Math.max(0, Math.min(8, pipSize)));
            const lastDigit = Number(quoteText.replace('.', '').slice(-1));
            if (triggerDigits.includes(lastDigit)) finish(lastDigit);
        });
        api.send({ ticks: symbol, subscribe: 1, req_id });
    });

const Myg = observer(() => {
    const { client } = useStore();
    const { connectionStatus, isAuthorized } = useApiBase();
    const [activeMygTab, setActiveMygTab] = useState<'myg' | 'masterplan' | 'differs' | 'killers'>('myg');
    const [symbols, setSymbols] = useState<VolatilitySymbol[]>([]);
    const [symbolsLoading, setSymbolsLoading] = useState(false);
    const [symbolsError, setSymbolsError] = useState('');
    const [market, setMarket] = useState('R_100');
    const [stake, setStake] = useState('1');
    const [tradeMode, setTradeMode] = useState<'ticks' | 'higher-lower' | 'high-payout' | 'over-under' | 'alternating-hl'>('ticks');
    const [barrierOffset, setBarrierOffset] = useState('1');
    const [higherBarrierOffset, setHigherBarrierOffset] = useState('0.6');
    const [lowerBarrierOffset, setLowerBarrierOffset] = useState('0.6');
    const [higherDuration, setHigherDuration] = useState('5');
    const [lowerDuration, setLowerDuration] = useState('2');
    const [highPayoutOffset, setHighPayoutOffset] = useState('1.5');
    const [lowPayoutOffset, setLowPayoutOffset] = useState('1.5');
    const [highPayoutDuration, setHighPayoutDuration] = useState('5');
    const [lowPayoutDuration, setLowPayoutDuration] = useState('5');
    const [overNumber, setOverNumber] = useState('3');
    const [underNumber, setUnderNumber] = useState('6');
    const [overUnderDuration, setOverUnderDuration] = useState('5');
    const [martingaleEnabled, setMartingaleEnabled] = useState(true);
    const [maxMartingaleSteps, setMaxMartingaleSteps] = useState('5');
    const [martingaleMultiplier, setMartingaleMultiplier] = useState('2');
    const nextSideRef = useRef<'HIGHER' | 'LOWER'>('HIGHER');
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
        const baseAmount = Number(stake);
        const amount = baseAmount;
        const highTick = Number(highPred);
        const lowTick = Number(lowPred);
        if (!Number.isFinite(amount) || amount <= 0) throw new Error('Enter a valid stake amount.');
        if (tradeMode === 'ticks') {
            if (!Number.isInteger(highTick) || highTick < 1 || highTick > DURATION_TICKS) throw new Error('High Tick prediction must be between 1 and 5.');
            if (!Number.isInteger(lowTick) || lowTick < 1 || lowTick > DURATION_TICKS) throw new Error('Low Tick prediction must be between 1 and 5.');
        }
        const overDigit = Number(overNumber);
        const underDigit = Number(underNumber);
        const overUnderTicks = Number(overUnderDuration);
        if (tradeMode === 'over-under') {
            if (!Number.isInteger(overDigit) || overDigit < 0 || overDigit > 8) throw new Error('OVER number must be a whole digit from 0 to 8.');
            if (!Number.isInteger(underDigit) || underDigit < 1 || underDigit > 9) throw new Error('UNDER number must be a whole digit from 1 to 9.');
            if (!Number.isInteger(overUnderTicks) || overUnderTicks < 1) throw new Error('Over / Under duration must be at least 1 tick.');
            if (martingaleEnabled && (!Number.isInteger(Number(maxMartingaleSteps)) || Number(maxMartingaleSteps) < 1 || Number(maxMartingaleSteps) > 10)) throw new Error('Martingale maximum steps must be between 1 and 10.');
            if (martingaleEnabled && (!Number.isFinite(Number(martingaleMultiplier)) || Number(martingaleMultiplier) <= 1 || Number(martingaleMultiplier) > 100)) throw new Error('Martingale multiplier must be greater than 1 and no more than 100.');
        }
        const offset = Number(barrierOffset);
        const higherTicks = Number(higherDuration);
        const lowerTicks = Number(lowerDuration);
        if (tradeMode === 'alternating-hl' && (!Number.isFinite(offset) || offset <= 0)) throw new Error('Barrier offset must be greater than zero.');
        const higherRelativeOffset = Number(higherBarrierOffset);
        const lowerRelativeOffset = Number(lowerBarrierOffset);
        if (tradeMode === 'higher-lower' && (!Number.isFinite(higherRelativeOffset) || higherRelativeOffset <= 0 || !Number.isFinite(lowerRelativeOffset) || lowerRelativeOffset <= 0)) throw new Error('Higher and Lower barrier offsets must both be greater than zero.');
        if (tradeMode === 'higher-lower' || tradeMode === 'alternating-hl') {
            if (!Number.isInteger(higherTicks) || higherTicks < 1) throw new Error('Higher duration must be at least 1 tick.');
            if (!Number.isInteger(lowerTicks) || lowerTicks < 1) throw new Error('Lower duration must be at least 1 tick.');
        }
        const highOffset = Number(highPayoutOffset);
        const lowOffset = Number(lowPayoutOffset);
        const highDuration = Number(highPayoutDuration);
        const lowDuration = Number(lowPayoutDuration);
        if (tradeMode === 'high-payout') {
            if (!Number.isFinite(highOffset) || highOffset <= 0 || !Number.isFinite(lowOffset) || lowOffset <= 0) throw new Error('Both high-payout barrier offsets must be greater than zero.');
            if (!Number.isInteger(highDuration) || highDuration < 5 || highDuration > 10 || !Number.isInteger(lowDuration) || lowDuration < 5 || lowDuration > 10) throw new Error('High Payout durations must be whole ticks between 5 and 10.');
            if (highDuration !== lowDuration) throw new Error('HEDGE BLOCKED: HIGHER and LOWER must use the same duration/expiry. Set both durations to the same number of ticks.');
        }
        if (!market) throw new Error('Select a Volatility index first.');
        if (!client.currency) throw new Error('Your Deriv account currency is not available. Reconnect your account.');

        const pairNumber = ++pairsRef.current;
        setPairs(pairNumber);
        let proposalRequests: Array<{ contractType: string; label: string; duration: number; selectedTick?: number; barrier?: string }>;
        if (tradeMode === 'high-payout') {
            const tickResponse = await sendRequest({ ticks: market });
            const entryPrice = Number(tickResponse?.tick?.quote);
            if (!Number.isFinite(entryPrice)) throw new Error('Deriv did not return a live entry quote for the selected market.');
            const legs = buildHighPayoutJamaaPair(
                entryPrice,
                market,
                amount,
                // Hedge orientation: HIGHER barrier below entry; LOWER barrier above entry.
                // Enforce identical duration/expiry before requesting either quote.
                // This improves hedge alignment but cannot guarantee a winning leg or prevent both losses
                // if execution timing, contract settlement rules, or market movement differ.
                { offset: highOffset, sideDir: '-', duration: highDuration },
                { offset: lowOffset, sideDir: '+', duration: lowDuration }
            );
            proposalRequests = legs.map(leg => ({
                contractType: leg.side,
                label: leg.side,
                duration: leg.duration,
                barrier: leg.barrier,
            }));
            addLog(`PAIR #${pairNumber} · ${market} · live entry ${entryPrice} · HIGHER barrier ${legs[0].barrier}, ${highDuration} ticks · LOWER barrier ${legs[1].barrier}, ${lowDuration} ticks · payout will use Deriv live quotes.`);
        } else if (tradeMode === 'over-under') {
            addLog(`FAST ENTRY · submitting OVER ${overDigit} and UNDER ${underDigit} together on ${market}.`);
            proposalRequests = [
                { contractType: 'DIGITOVER', label: `OVER ${overDigit}`, duration: overUnderTicks, barrier: String(overDigit) },
                { contractType: 'DIGITUNDER', label: `UNDER ${underDigit}`, duration: overUnderTicks, barrier: String(underDigit) },
            ];
            addLog(`PAIR #${pairNumber} · ${market} · requesting OVER ${overDigit} and UNDER ${underDigit} together · ${overUnderTicks} ticks · stake ${amount.toFixed(2)} per contract${martingaleEnabled ? ` · Martingale x${Number(martingaleMultiplier)} step ${martingaleStepRef.current}/${maxMartingaleSteps}` : ''}`);
        } else if (tradeMode === 'alternating-hl') {
            const side = nextSideRef.current;
            const decimals = Math.min(6, Math.max(0, (barrierOffset.split('.')[1] || '').length || 2));
            const safeOffset = Math.abs(offset).toFixed(decimals);
            const duration = side === 'HIGHER' ? higherTicks : lowerTicks;
            const barrier = side === 'HIGHER' ? `-${safeOffset}` : `+${safeOffset}`;
            proposalRequests = [{ contractType: side, label: side, duration, barrier }];
            addLog(`ALTERNATING TRADE #${pairNumber} · ${market} · ${side} · barrier ${barrier} · ${duration} ticks · stake ${amount.toFixed(2)} ${client.currency}`);
        } else if (tradeMode === 'higher-lower') {
            // Configurable relative barriers for the simultaneous Higher/Lower pair.
            // HIGHER uses a positive offset; LOWER uses a negative offset, as requested.
            const higherDecimals = Math.min(6, Math.max(0, (higherBarrierOffset.split('.')[1] || '').length));
            const lowerDecimals = Math.min(6, Math.max(0, (lowerBarrierOffset.split('.')[1] || '').length));
            const higherBarrier = `+${Math.abs(higherRelativeOffset).toFixed(higherDecimals)}`;
            const lowerBarrier = `-${Math.abs(lowerRelativeOffset).toFixed(lowerDecimals)}`;
            proposalRequests = [
                { contractType: 'HIGHER', label: 'HIGHER', duration: higherTicks, barrier: higherBarrier },
                { contractType: 'LOWER', label: 'LOWER', duration: lowerTicks, barrier: lowerBarrier },
            ];
            addLog(`PAIR #${pairNumber} · ${market} · relative HIGHER barrier ${higherBarrier} (${higherTicks} ticks) · relative LOWER barrier ${lowerBarrier} (${lowerTicks} ticks)`);
        } else {
            proposalRequests = [
                { contractType: highPredType, label: `${highPredType} tick ${highTick}`, duration: DURATION_TICKS, selectedTick: highTick },
                { contractType: lowPredType, label: `${lowPredType} tick ${lowTick}`, duration: DURATION_TICKS, selectedTick: lowTick },
            ];
            addLog(`PAIR #${pairNumber} · ${market} · requesting ${highPredType} (tick ${highTick}) and ${lowPredType} (tick ${lowTick})`);
        }
        const proposalResults = await Promise.allSettled(proposalRequests.map(request =>
            sendRequest({
                proposal: 1,
                amount,
                // New Deriv API: only a streamed proposal ID can be used by buy.
                // Keep the quote subscription alive until the paired buy requests are sent.
                subscribe: 1,
                basis: 'stake',
                contract_type: request.contractType,
                currency: client.currency,
                duration: request.duration,
                duration_unit: 't',
                ...(request.selectedTick !== undefined ? { selected_tick: request.selectedTick } : {}),
                ...(request.barrier !== undefined ? { barrier: request.barrier } : {}),
                underlying_symbol: market,
            })
        ));
        const proposalFailures = proposalResults
            .map((result, index) => ({ result, request: proposalRequests[index] }))
            .filter(item => item.result.status === 'rejected')
            .map(item => {
                const reason = item.result.status === 'rejected' ? item.result.reason : null;
                const message = reason instanceof Error ? reason.message : String(reason || 'Unknown proposal error');
                addLog(`PROPOSAL REJECTED · ${item.request.label} · ${message} · duration ${item.request.duration} ticks · barrier ${item.request.barrier ?? 'none'} · symbol ${market}`);
                return `${item.request.label}: ${message}`;
            });
        if (proposalFailures.length) {
            throw new Error(`Deriv rejected ${proposalFailures.length} proposal(s): ${proposalFailures.join(' | ')}. No contracts were bought.`);
        }
        const proposals = proposalResults.map(result => {
            if (result.status !== 'fulfilled') throw new Error('Proposal request failed unexpectedly.');
            return result.value;
        });
        const proposalIds = proposals.map((response, index) => {
            const proposalId = response?.proposal?.id;
            if (!proposalId) throw new Error(`Deriv did not return a ${proposalRequests[index].contractType} price proposal.`);
            return proposalId;
        });

        // Wait for both quotes before sending either buy request, so the pair is entered as closely together as possible.
        const purchases = await Promise.all(proposals.map((response, index) => {
            const request = proposalRequests[index];
            const proposalId = response?.proposal?.id;
            const askPrice = Number(response?.proposal?.ask_price);
            if (!proposalId || !Number.isFinite(askPrice) || askPrice <= 0) {
                throw new Error(`Deriv returned an invalid ${request.contractType} proposal price.`);
            }
            const quotedPayout = Number(response?.proposal?.payout);
            const actualMultiplier = Number.isFinite(quotedPayout) && askPrice > 0 ? quotedPayout / askPrice : null;
            addLog(`DERIV QUOTE · ${request.label} · stake ${askPrice.toFixed(2)} ${client.currency} · payout ${Number.isFinite(quotedPayout) ? `${quotedPayout.toFixed(2)} ${client.currency}` : 'not supplied'}${actualMultiplier !== null ? ` · multiplier ${actualMultiplier.toFixed(2)}×` : ''}. Using Deriv's actual quote; no local payout minimum.`);
            return sendRequest({ buy: proposalId, price: askPrice });
        }));
        // Release the live proposal streams after both buy requests have been submitted.
        proposals.forEach(response => {
            const subscriptionId = response?.subscription?.id;
            if (subscriptionId !== undefined) {
                try { api_base.api?.send({ forget: subscriptionId }); } catch { /* connection may have closed */ }
            }
        });
        const contractIds = purchases.map((response, index) => {
            const contractId = response?.buy?.contract_id;
            if (!contractId) throw new Error(`Deriv did not return a ${proposalRequests[index].contractType} contract ID.`);
            addLog(`BOUGHT ${proposalRequests[index].label} · ${market}${proposalRequests[index].barrier ? ` · barrier ${proposalRequests[index].barrier}` : ''} · contract #${contractId}`);
            return Number(contractId);
        });

        const results = await Promise.all(contractIds.map(contractId => waitForContract(contractId)));
        let pairProfit = results.reduce((sum, contract) => sum + Number(contract.profit || 0), 0);
        if (tradeMode === 'alternating-hl') {
            nextSideRef.current = nextSideRef.current === 'HIGHER' ? 'LOWER' : 'HIGHER';
            addLog(`NEXT SIDE · ${nextSideRef.current} will trade after this settled contract.`);
        }
        results.forEach((contract, index) => {
            const profit = Number(contract.profit || 0);
            const entry = contract.entry_spot ?? contract.entry_tick ?? 'n/a';
            const exit = contract.exit_spot ?? contract.exit_tick ?? 'n/a';
            const actualBarrier = contract.barrier ?? proposalRequests[index].barrier ?? 'n/a';
            addLog(`${proposalRequests[index].label} ${contract.status?.toUpperCase() || 'SETTLED'} · barrier ${actualBarrier} · entry ${entry} · exit ${exit} · profit ${profit >= 0 ? '+' : ''}${profit.toFixed(2)} ${client.currency}`);
        });
        if (tradeMode === 'over-under') {
            const recoverLosingSide = async (index: number): Promise<number> => {
                const initialProfit = Number(results[index].profit || 0);
                if (initialProfit >= 0) return 0;
                const request = proposalRequests[index];
                if (!martingaleEnabled) {
                    addLog(`${request.label} LOSS · Martingale is OFF; no recovery order sent.`);
                    return 0;
                }
                let recoveryProfit = 0;
                for (let step = 1; step <= Number(maxMartingaleSteps); step += 1) {
                    if (!runningRef.current) {
                        addLog(`${request.label} recovery stopped by user.`);
                        break;
                    }
                    const recoveryStake = Number((baseAmount * Math.pow(Number(martingaleMultiplier), step)).toFixed(2));
                    addLog(`FAST RECOVERY ${step}/${maxMartingaleSteps} · ${request.label} ONLY · stake ${recoveryStake.toFixed(2)} ${client.currency}.`);
                    const quote = await sendRequest({
                        proposal: 1, amount: recoveryStake, subscribe: 1, basis: 'stake',
                        contract_type: request.contractType, currency: client.currency,
                        duration: request.duration, duration_unit: 't',
                        barrier: request.barrier, underlying_symbol: market,
                    });
                    const proposalId = quote?.proposal?.id;
                    const askPrice = Number(quote?.proposal?.ask_price);
                    if (!proposalId || !Number.isFinite(askPrice) || askPrice <= 0) {
                        const subscriptionId = quote?.subscription?.id;
                        if (subscriptionId !== undefined) {
                            try { api_base.api?.send({ forget: subscriptionId }); } catch { /* socket may close */ }
                        }
                        throw new Error(`Deriv returned an invalid ${request.label} recovery quote.`);
                    }
                    const bought = await sendRequest({ buy: proposalId, price: askPrice });
                    const subscriptionId = quote?.subscription?.id;
                    if (subscriptionId !== undefined) {
                        try { api_base.api?.send({ forget: subscriptionId }); } catch { /* socket may close */ }
                    }
                    const recoveryContractId = Number(bought?.buy?.contract_id);
                    if (!recoveryContractId) throw new Error(`Deriv did not return a ${request.label} recovery contract ID.`);
                    addLog(`RECOVERY BOUGHT · ${request.label} ONLY · contract #${recoveryContractId} · stake ${askPrice.toFixed(2)} ${client.currency}.`);
                    const settled = await waitForContract(recoveryContractId);
                    recoveryProfit = Number(settled.profit || 0);
                    pairProfit += recoveryProfit;
                    addLog(`${request.label} RECOVERY ${settled.status?.toUpperCase() || 'SETTLED'} · profit ${recoveryProfit >= 0 ? '+' : ''}${recoveryProfit.toFixed(2)} ${client.currency}.`);
                    if (recoveryProfit >= 0) {
                        addLog(`${request.label} recovery won · this side returns to base stake on the next pair.`);
                        break;
                    }
                }
                if (recoveryProfit < 0 && runningRef.current) {
                    addLog(`${request.label} MARTINGALE LIMIT REACHED · stopping MYG after ${maxMartingaleSteps} recovery attempts.`);
                    runningRef.current = false;
                }
                return recoveryProfit;
            };
            await Promise.all(results.map((contract, index) =>
                Number(contract.profit || 0) < 0 ? recoverLosingSide(index) : Promise.resolve(0)
            ));
        }
        pnlRef.current = Number((pnlRef.current + pairProfit).toFixed(2));
        setPnl(pnlRef.current);
        addLog(`PAIR #${pairNumber} INCLUDING RECOVERY · ${pairProfit >= 0 ? '+' : ''}${pairProfit.toFixed(2)} ${client.currency} · SESSION P/L ${pnlRef.current.toFixed(2)}`);
        return pnlRef.current;
    };

    const start = async () => {
        if (runningRef.current) return;
        if (connectionStatus !== CONNECTION_STATUS.OPENED || !isAuthorized || !client.is_logged_in) {
            addLog('Log in to Deriv and wait for the account connection before starting MYG.');
            return;
        }
        runningRef.current = true;
        if (tradeMode === 'alternating-hl') nextSideRef.current = 'HIGHER';
        setRunning(true);
        addLog(`MYG started · ${tradeMode === 'over-under' ? 'Over / Under: repeat pairs, wait for a fresh entry trigger after every settled pair' : tradeMode === 'alternating-hl' ? 'Alternating HIGHER then LOWER, one contract at a time' : mode === 'loop' ? 'Repeat mode' : 'One pair'} · ${market}${tradeMode === 'over-under' && martingaleEnabled ? ` · Martingale x${Number(martingaleMultiplier)} ON` : ''}`);
        try {
            do {
                const total = await runPair();
                const tp = Number(takeProfit) || 0;
                const sl = Number(stopLoss) || 0;
                if ((tp > 0 && total >= tp) || (sl > 0 && total <= -sl)) {
                    addLog('Take-profit / stop-loss limit reached. MYG stopped.');
                    break;
                }
            } while (runningRef.current && (mode === 'loop' || tradeMode === 'over-under'));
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
                    <p>Deriv Tick Predictions and Higher / Lower Barrier Trading</p>
                </div>
                <span className={connected ? 'myg__connection myg__connection--online' : 'myg__connection'}>
                    <i /> {connected ? 'Deriv connected' : 'Connect Deriv account'}
                </span>
            </header>

            <nav className='myg__tabs' aria-label='MyG tools'>
                <button type='button' className={activeMygTab === 'myg' ? 'myg__tab myg__tab--active' : 'myg__tab'} onClick={() => setActiveMygTab('myg')}>MyG</button>
                <button type='button' className={activeMygTab === 'masterplan' ? 'myg__tab myg__tab--active' : 'myg__tab'} onClick={() => setActiveMygTab('masterplan')}>MasterPlan</button>
                <button type='button' className={activeMygTab === 'differs' ? 'myg__tab myg__tab--active' : 'myg__tab'} onClick={() => setActiveMygTab('differs')}>Differs</button>
                <button type='button' className={activeMygTab === 'killers' ? 'myg__tab myg__tab--active' : 'myg__tab'} onClick={() => setActiveMygTab('killers')}>The Killers</button>
            </nav>
            {activeMygTab === 'masterplan' ? <MasterPlan /> : activeMygTab === 'differs' ? <Differs /> : activeMygTab === 'killers' ? <Killers /> : <>
            <div className='myg__stats'>
                <div><span>Pairs</span><strong>{pairs}</strong></div>
                <div><span>Session P/L</span><strong className={pnl >= 0 ? 'myg__positive' : 'myg__negative'}>{pnl >= 0 ? '+' : ''}{pnl.toFixed(2)} {client.currency || ''}</strong></div>
                <div><span>Trading mode</span><strong>{tradeMode === 'ticks' ? 'High / Low Tick' : tradeMode === 'over-under' ? 'Over / Under' : tradeMode === 'high-payout' ? 'High Payout Pair' : tradeMode === 'alternating-hl' ? 'Alternating H/L' : 'Higher / Lower'}</strong></div>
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
                <label>Trading mode
                    <select value={tradeMode} onChange={event => { const next = event.target.value as 'ticks' | 'higher-lower' | 'high-payout' | 'over-under' | 'alternating-hl'; setTradeMode(next); if (next === 'alternating-hl') setMode('loop'); }} disabled={running}>
                        <option value='ticks'>High Tick / Low Tick</option>
                        <option value='higher-lower'>Higher / Lower (both together)</option>
                        <option value='alternating-hl'>Alternating Higher / Lower</option>
                        <option value='high-payout'>High Payout Pair</option>
                        <option value='over-under'>Over / Under Pair</option>
                    </select>
                </label>
                {tradeMode === 'over-under' && <>
                    <label>OVER number (0–8)
                        <input type='number' min='0' max='8' step='1' value={overNumber} onChange={event => setOverNumber(event.target.value)} disabled={running} />
                    </label>
                    <label>UNDER number (1–9)
                        <input type='number' min='1' max='9' step='1' value={underNumber} onChange={event => setUnderNumber(event.target.value)} disabled={running} />
                    </label>
                    <label>Duration (ticks)
                        <input type='number' min='1' step='1' value={overUnderDuration} onChange={event => setOverUnderDuration(event.target.value)} disabled={running} />
                    </label>
                    <label className='myg__martingale-toggle'>
                        <input type='checkbox' checked={martingaleEnabled} onChange={event => setMartingaleEnabled(event.target.checked)} disabled={running} />
                        Martingale (recover each losing side separately)
                    </label>
                    {martingaleEnabled && <>
                    <label>Martingale multiplier (greater than 1; e.g. 2, 2.5, 3, 5)
                        <input type='number' min='1.01' max='100' step='0.01' value={martingaleMultiplier} onChange={event => setMartingaleMultiplier(event.target.value)} disabled={running} />
                    </label>
                    <label>Maximum Martingale recovery steps (1–10)
                        <input type='number' min='1' max='10' step='1' value={maxMartingaleSteps} onChange={event => setMaxMartingaleSteps(event.target.value)} disabled={running} />
                    </label>
                    </>}
                </>}
                {tradeMode === 'higher-lower' && <>
                    <label>HIGHER barrier offset (positive, default 0.6)
                        <input type='number' min='0.000001' step='0.000001' value={higherBarrierOffset} onChange={event => setHigherBarrierOffset(event.target.value)} disabled={running} />
                    </label>
                    <label>LOWER barrier offset (negative, default -0.6)
                        <input type='number' min='0.000001' step='0.000001' value={lowerBarrierOffset} onChange={event => setLowerBarrierOffset(event.target.value)} disabled={running} />
                    </label>
                </>}
                {tradeMode === 'alternating-hl' && <>
                    <label>Barrier offset (price units)
                        <input type='number' min='0.0001' step='0.0001' value={barrierOffset} onChange={event => setBarrierOffset(event.target.value)} disabled={running} />
                    </label>
                </>}
                {(tradeMode === 'higher-lower' || tradeMode === 'alternating-hl') && <>
                    <label>Higher duration (ticks)
                        <input type='number' min='1' step='1' value={higherDuration} onChange={event => setHigherDuration(event.target.value)} disabled={running} />
                    </label>
                    <label>Lower duration (ticks)
                        <input type='number' min='1' step='1' value={lowerDuration} onChange={event => setLowerDuration(event.target.value)} disabled={running} />
                    </label>
                </>}
                {tradeMode === 'high-payout' && <>
                    <label>HIGHER barrier offset
                        <input type='number' min='0.0001' step='0.0001' value={highPayoutOffset} onChange={event => setHighPayoutOffset(event.target.value)} disabled={running} />
                    </label>
                    <label>HIGHER duration (ticks, 5–10)
                        <input type='number' min='5' max='10' step='1' value={highPayoutDuration} onChange={event => { setHighPayoutDuration(event.target.value); setLowPayoutDuration(event.target.value); }} disabled={running} />
                    </label>
                    <label>LOWER barrier offset
                        <input type='number' min='0.0001' step='0.0001' value={lowPayoutOffset} onChange={event => setLowPayoutOffset(event.target.value)} disabled={running} />
                    </label>
                    <label>LOWER duration (ticks, synced 5–10)
                        <input type='number' min='5' max='10' step='1' value={lowPayoutDuration} onChange={event => { setLowPayoutDuration(event.target.value); setHighPayoutDuration(event.target.value); }} disabled={running} />
                    </label>
                </>}
                {tradeMode === 'ticks' && <>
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
                </>}
                <label>Run mode
                    <select value={mode} onChange={event => setMode(event.target.value as 'once' | 'loop')} disabled={running}>
                        {tradeMode === 'alternating-hl' ? <option value='loop'>Repeat HIGHER / LOWER alternately</option> : <><option value='once'>One pair</option><option value='loop'>Repeat pairs</option></>}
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
                MYG uses the existing Deriv connection. Alternating Higher / Lower opens one contract at a time: HIGHER (configured duration) first, waits for settlement, then LOWER (configured duration), and repeats. It does not open both sides together in this mode. Other pair modes continue to place their configured contracts. Over / Under Pair immediately sends OVER 3 and UNDER 6 together (or your configured barriers), with no entry-trigger wait. If OVER loses, it repeats OVER only; if UNDER loses, it repeats UNDER only. Each losing side has its own independent Martingale recovery chain, using your multiplier and maximum attempts. The two recovery chains can run concurrently. High Payout Pair requires matching HIGHER/LOWER durations (5–10 ticks), keeps HIGHER barrier below entry and LOWER barrier above entry, and waits for both Deriv quotes before sending both buy requests. These safeguards align the hedge but cannot guarantee that one leg wins or prevent both legs from losing. It buys at Deriv's returned live ask price, using the actual payout quote. MYG no longer rejects a valid Deriv quote because of a locally configured minimum payout multiplier. Deriv may still reject a proposal or return no offer for an unavailable contract. Stop prevents the next pair; active contracts continue to settle. Test on a demo account first.
            </div>

            <div className='myg__journal'>
                <div className='myg__journal-title'><strong>MYG Journal</strong><span>{logs.length} events</span></div>
                <div className='myg__journal-lines' aria-live='polite'>
                    {logs.length ? logs.map((line, index) => <div key={index}>{line}</div>) : <p>MYG activity will appear here.</p>}
                </div>
            </div>
            </>}
        </section>
    );
});

export default Myg;
