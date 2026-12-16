export const DERIV_MARKETS = [
    { symbol: 'R_10', label: 'Volatility 10 Index', group: 'Standard' },
    { symbol: 'R_25', label: 'Volatility 25 Index', group: 'Standard' },
    { symbol: 'R_50', label: 'Volatility 50 Index', group: 'Standard' },
    { symbol: 'R_75', label: 'Volatility 75 Index', group: 'Standard' },
    { symbol: 'R_100', label: 'Volatility 100 Index', group: 'Standard' },
    { symbol: '1HZ10V', label: 'Volatility 10 (1s) Index', group: '1-second' },
    { symbol: '1HZ25V', label: 'Volatility 25 (1s) Index', group: '1-second' },
    { symbol: '1HZ50V', label: 'Volatility 50 (1s) Index', group: '1-second' },
    { symbol: '1HZ75V', label: 'Volatility 75 (1s) Index', group: '1-second' },
    { symbol: '1HZ100V', label: 'Volatility 100 (1s) Index', group: '1-second' },
] as const;

export type MarketSymbol = (typeof DERIV_MARKETS)[number]['symbol'];
export type TickSnapshot = {
    symbol: string;
    quote: number;
    epoch: number;
    digits: number[];
    counts: number[];
    percentages: number[];
    tickCount: number;
    lastDigit: number;
    pipSize: number;
    rises?: number[];
};

type DerivMessage = {
    authorize?: { currency?: string; loginid?: string };
    error?: { code?: string; message?: string };
    msg_type?: string;
    req_id?: number;
    tick?: { quote?: number; epoch?: number; pip_size?: number };
    symbol?: string;
    proposal?: { id?: string; ask_price?: number };
    buy?: { contract_id?: number; buy_price?: number };
    proposal_open_contract?: {
        contract_id?: number;
        status?: string;
        profit?: number;
        is_sold?: number;
    };
};

type ClientCallbacks = {
    onStatus: (status: 'connecting' | 'connected' | 'disconnected' | 'error', detail?: string) => void;
    onTick: (snapshot: TickSnapshot) => void;
    onLog: (level: 'info' | 'success' | 'warning' | 'error', message: string, data?: unknown) => void;
    onContractUpdate: (contract: NonNullable<DerivMessage['proposal_open_contract']>) => void;
};

export class DerivLiveClient {
    private socket: WebSocket | null = null;
    private requestId = 0;
    private readonly pending = new Map<number, { resolve: (value: DerivMessage) => void; reject: (error: Error) => void }>();
    private readonly digitsBySymbol = new Map<string, number[]>();
    private callbacks: ClientCallbacks;

    constructor(private readonly appId: string, callbacks: ClientCallbacks) {
        this.callbacks = callbacks;
    }

    connect(): Promise<void> {
        if (this.socket?.readyState === WebSocket.OPEN) return Promise.resolve();
        if (this.socket?.readyState === WebSocket.CONNECTING) {
            return new Promise((resolve, reject) => {
                const started = Date.now();
                const check = () => {
                    if (this.socket?.readyState === WebSocket.OPEN) resolve();
                    else if (this.socket?.readyState === WebSocket.CLOSED || Date.now() - started > 15000) {
                        reject(new Error('The Deriv WebSocket connection could not be opened.'));
                    } else setTimeout(check, 100);
                };
                check();
            });
        }
        if (!/^\d+$/.test(this.appId)) return Promise.reject(new Error('The Deriv App ID is not configured for this deployment.'));

        this.callbacks.onStatus('connecting');
        return new Promise((resolve, reject) => {
            const socket = new WebSocket(`wss://ws.derivws.com/websockets/v3?app_id=${encodeURIComponent(this.appId)}`);
            this.socket = socket;
            const timeout = window.setTimeout(() => {
                if (socket.readyState !== WebSocket.OPEN) {
                    socket.close();
                    reject(new Error('The Deriv WebSocket connection timed out.'));
                }
            }, 15000);

            socket.onopen = () => {
                window.clearTimeout(timeout);
                this.callbacks.onStatus('connected');
                this.callbacks.onLog('success', 'Connected to the Deriv WebSocket API.');
                DERIV_MARKETS.forEach(({ symbol }) => {
                    this.digitsBySymbol.set(symbol, []);
                    socket.send(JSON.stringify({ ticks: symbol, subscribe: 1 }));
                });
                this.callbacks.onLog('info', 'Subscribed to live ticks for 10 Volatility markets.');
                resolve();
            };
            socket.onmessage = event => this.handleMessage(event.data);
            socket.onerror = () => {
                this.callbacks.onStatus('error', 'A WebSocket network error occurred.');
                this.callbacks.onLog('error', 'A WebSocket network error occurred.');
            };
            socket.onclose = () => {
                this.callbacks.onStatus('disconnected');
                this.callbacks.onLog('warning', 'The Deriv WebSocket connection closed.');
                this.pending.forEach(request => request.reject(new Error('The Deriv connection closed.')));
                this.pending.clear();
            };
        });
    }

    async authorize(token: string): Promise<string> {
        const response = await this.request({ authorize: token });
        if (response.error) throw new Error(response.error.message ?? 'Deriv authorization failed.');
        const currency = response.authorize?.currency;
        if (!currency) throw new Error('Deriv authorization did not return the account currency.');
        this.callbacks.onLog('success', 'Deriv account authorization succeeded.', {
            loginid: response.authorize?.loginid,
            currency,
        });
        return currency;
    }

    async buyDigitContract(options: {
        symbol: string;
        contractType: 'DIGITOVER' | 'DIGITUNDER';
        barrier: number;
        stake: number;
        currency: string;
        duration?: number;
    }): Promise<number> {
        return this.buyContract({
            symbol: options.symbol,
            contractType: options.contractType,
            barrier: String(options.barrier),
            stake: options.stake,
            currency: options.currency,
            duration: options.duration,
        });
    }

    async buyHigherLowerContract(options: {
        symbol: string;
        direction: 'Higher' | 'Lower';
        barrierOffset: number;
        stake: number;
        currency: string;
        duration: number;
    }): Promise<number> {
        const contractType = options.direction === 'Higher' ? 'CALL' : 'PUT';
        const barrier =
            options.direction === 'Higher' ? -Math.abs(options.barrierOffset) : Math.abs(options.barrierOffset);
        return this.buyContract({
            symbol: options.symbol,
            contractType,
            barrier: String(barrier),
            stake: options.stake,
            currency: options.currency,
            duration: options.duration,
        });
    }

    disconnect(): void {
        this.socket?.close();
        this.socket = null;
    }

    private async buyContract(options: {
        symbol: string;
        contractType: 'DIGITOVER' | 'DIGITUNDER' | 'CALL' | 'PUT';
        barrier: string;
        stake: number;
        currency: string;
        duration?: number;
    }): Promise<number> {
        const proposal = await this.request({
            proposal: 1,
            amount: options.stake,
            basis: 'stake',
            contract_type: options.contractType,
            currency: options.currency,
            duration: options.duration ?? 1,
            duration_unit: 't',
            symbol: options.symbol,
            barrier: options.barrier,
        });
        if (proposal.error) throw new Error(proposal.error.message ?? 'The trade proposal was rejected.');
        const proposalId = proposal.proposal?.id;
        if (!proposalId) throw new Error('Deriv did not return a proposal ID.');

        const purchase = await this.request({ buy: proposalId, price: options.stake });
        if (purchase.error) throw new Error(purchase.error.message ?? 'The trade could not be purchased.');
        const contractId = purchase.buy?.contract_id;
        if (!contractId) throw new Error('Deriv did not return a contract ID.');
        this.callbacks.onLog('success', 'Live contract purchased.', {
            contractId,
            symbol: options.symbol,
            contractType: options.contractType,
            barrier: options.barrier,
            stake: options.stake,
        });
        this.socket?.send(JSON.stringify({ proposal_open_contract: 1, contract_id: contractId, subscribe: 1 }));
        return contractId;
    }

    private request(payload: Record<string, unknown>): Promise<DerivMessage> {
        if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
            return Promise.reject(new Error('Connect to Deriv before making this request.'));
        }
        const reqId = ++this.requestId;
        return new Promise((resolve, reject) => {
            const timeout = window.setTimeout(() => {
                this.pending.delete(reqId);
                reject(new Error('Deriv did not respond before the request timed out.'));
            }, 15000);
            this.pending.set(reqId, {
                resolve: response => {
                    window.clearTimeout(timeout);
                    resolve(response);
                },
                reject: error => {
                    window.clearTimeout(timeout);
                    reject(error);
                },
            });
            this.socket?.send(JSON.stringify({ ...payload, req_id: reqId }));
        });
    }

    private handleMessage(raw: string): void {
        let message: DerivMessage;
        try {
            message = JSON.parse(raw) as DerivMessage;
        } catch {
            this.callbacks.onLog('error', 'Received an unreadable message from the Deriv API.');
            return;
        }

        if (message.req_id && this.pending.has(message.req_id)) {
            const request = this.pending.get(message.req_id)!;
            this.pending.delete(message.req_id);
            if (message.error) request.reject(new Error(`${message.error.code ?? 'API error'}: ${message.error.message}`));
            else request.resolve(message);
        }

        if (message.msg_type === 'ticks' && message.tick && message.symbol) {
            const quote = Number(message.tick.quote);
            const pipSize = Number(message.tick.pip_size ?? 2);
            if (!Number.isFinite(quote)) return;
            const formatted = quote.toFixed(Math.min(Math.max(pipSize, 0), 10));
            const lastDigit = Number(formatted.replace('.', '').slice(-1));
            const digits = this.digitsBySymbol.get(message.symbol) ?? [];
            digits.push(lastDigit);
            if (digits.length > 100) digits.shift();
            this.digitsBySymbol.set(message.symbol, digits);
            const counts = Array.from({ length: 10 }, (_, digit) => digits.filter(value => value === digit).length);
            const percentages = counts.map(count => (digits.length ? (count / digits.length) * 100 : 0));
            this.callbacks.onTick({
                symbol: message.symbol,
                quote,
                epoch: Number(message.tick.epoch ?? Date.now() / 1000),
                digits: [...digits],
                counts,
                percentages,
                tickCount: digits.length,
                lastDigit,
                pipSize,
            });
        }

        if (message.msg_type === 'proposal_open_contract' && message.proposal_open_contract) {
            this.callbacks.onContractUpdate(message.proposal_open_contract);
        }
    }
}
