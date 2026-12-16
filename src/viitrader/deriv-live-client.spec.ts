import { DerivLiveClient } from './deriv-live-client';

class MockWebSocket {
    static readonly OPEN = 1;
    static readonly CONNECTING = 0;
    static readonly CLOSED = 3;
    static latest: MockWebSocket;

    readyState = MockWebSocket.CONNECTING;
    onopen: (() => void) | null = null;
    onmessage: ((event: { data: string }) => void) | null = null;
    onerror: (() => void) | null = null;
    onclose: (() => void) | null = null;
    sentMessages: Record<string, unknown>[] = [];

    constructor(readonly url: string) {
        MockWebSocket.latest = this;
    }

    send(data: string) {
        this.sentMessages.push(JSON.parse(data) as Record<string, unknown>);
    }

    close() {
        this.readyState = MockWebSocket.CLOSED;
        this.onclose?.();
    }

    open() {
        this.readyState = MockWebSocket.OPEN;
        this.onopen?.();
    }

    respond(message: Record<string, unknown>) {
        this.onmessage?.({ data: JSON.stringify(message) });
    }
}

describe('DerivLiveClient higher/lower contracts', () => {
    const originalWebSocket = globalThis.WebSocket;
    let client: DerivLiveClient;
    let onMarkets: jest.Mock;
    let onContractPurchased: jest.Mock;

    beforeEach(() => {
        Object.defineProperty(globalThis, 'WebSocket', { configurable: true, value: MockWebSocket });
        onMarkets = jest.fn();
        onContractPurchased = jest.fn();
        client = new DerivLiveClient('12345', {
            onStatus: jest.fn(),
            onMarkets,
            onTick: jest.fn(),
            onLog: jest.fn(),
            onContractPurchased,
            onContractUpdate: jest.fn(),
        });
    });

    it('discovers and subscribes to supported standard and 1-second Volatility markets', async () => {
        const connection = client.connect();
        const socket = MockWebSocket.latest;
        socket.open();
        await connection;

        const activeSymbolsRequest = socket.sentMessages.find(message => message.active_symbols);
        socket.respond({
            req_id: activeSymbolsRequest?.req_id,
            msg_type: 'active_symbols',
            active_symbols: [
                { symbol: 'R_75', display_name: 'Volatility 75 Index' },
                { symbol: '1HZ75V', display_name: 'Volatility 75 (1s) Index' },
                { symbol: 'frxEURUSD', display_name: 'EUR/USD' },
            ],
        });

        expect(onMarkets).toHaveBeenCalledWith([
            { symbol: 'R_75', label: 'Volatility 75 Index', group: 'Standard' },
            { symbol: '1HZ75V', label: 'Volatility 75 (1s) Index', group: '1-second' },
        ]);
        expect(socket.sentMessages).toContainEqual({ ticks: 'R_75', subscribe: 1 });
        expect(socket.sentMessages).toContainEqual({ ticks: '1HZ75V', subscribe: 1 });
    });

    afterEach(() => {
        client.disconnect();
        Object.defineProperty(globalThis, 'WebSocket', { configurable: true, value: originalWebSocket });
    });

    it.each([
        ['Higher', 'CALL', '-0.25'],
        ['Lower', 'PUT', '0.25'],
    ] as const)('sends %s as a tick contract with the correct relative barrier', async (direction, contractType, barrier) => {
        const connection = client.connect();
        const socket = MockWebSocket.latest;
        socket.open();
        await connection;

        const purchase = client.buyHigherLowerContract({
            symbol: '1HZ75V',
            direction,
            barrierOffset: 0.25,
            stake: 1,
            currency: 'USD',
            duration: 3,
        });

        const proposalRequest = socket.sentMessages.find(message => message.proposal === 1);
        expect(proposalRequest).toMatchObject({
            amount: 1,
            basis: 'stake',
            contract_type: contractType,
            currency: 'USD',
            duration: 3,
            duration_unit: 't',
            symbol: '1HZ75V',
            barrier,
        });
        socket.respond({ req_id: proposalRequest?.req_id, proposal: { id: 'proposal-id' } });
        await Promise.resolve();

        const buyRequest = socket.sentMessages.find(message => message.buy === 'proposal-id');
        expect(buyRequest).toBeDefined();
        socket.respond({ req_id: buyRequest?.req_id, buy: { contract_id: 987 } });

        await expect(purchase).resolves.toBe(987);
        expect(onContractPurchased).toHaveBeenCalledWith(987);
        expect(socket.sentMessages).toContainEqual({
            proposal_open_contract: 1,
            contract_id: 987,
            subscribe: 1,
        });
    });
});
