type ApiRequest = { method?: string; query: { symbol?: string | string[] } };
type ApiResponse = { status: (code: number) => ApiResponse; json: (body: unknown) => void };

function bridgeConfig() {
    const raw = process.env.FOREX_MT5_BRIDGE_URL;
    const key = process.env.MT5_AGENT_API_KEY;
    if (!raw || !key) return null;
    let url: URL;
    try { url = new URL(raw); } catch { return null; }
    if (url.protocol !== 'https:') return null;
    return { base: url.toString().replace(/\\/$/, ''), key };
}

export default async function handler(req: ApiRequest, res: ApiResponse) {
    if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
    const requested = Array.isArray(req.query.symbol) ? req.query.symbol[0] : req.query.symbol;
    const allowed = ['EURUSD', 'GBPUSD', 'USDJPY', 'XAUUSD'];
    const baseSymbol = String(requested ?? '').toUpperCase();
    if (!allowed.includes(baseSymbol)) return res.status(400).json({ error: 'Unsupported market.' });
    const config = bridgeConfig();
    if (!config) return res.status(503).json({ error: 'Secure MT5 bridge is not configured.' });
    try {
        const headers = { 'X-Agent-Key': config.key, Accept: 'application/json' };
        const statusResponse = await fetch(`${config.base}/mt5/status`, {
            headers, signal: AbortSignal.timeout(10000), cache: 'no-store',
        });
        if (!statusResponse.ok) return res.status(503).json({ error: 'MT5 bridge is not connected.' });
        const status: any = await statusResponse.json();
        const matches = (Array.isArray(status.symbols) ? status.symbols : [])
            .filter((name: unknown) => typeof name === 'string' && (name as string).toUpperCase().startsWith(baseSymbol));
        const exact = matches.filter((name: string) => name.toUpperCase() === baseSymbol);
        const candidates = exact.length ? exact : matches;
        if (candidates.length !== 1) return res.status(409).json({
            error: candidates.length ? 'More than one broker symbol matches. Exact symbol selection is required.' : 'Market is not visible in MT5 Market Watch.',
            candidates,
        });
        const symbol = candidates[0];
        const response = await fetch(`${config.base}/mt5/analyse/${encodeURIComponent(symbol)}`, {
            headers, signal: AbortSignal.timeout(15000), cache: 'no-store',
        });
        const result: any = await response.json().catch(() => ({}));
        if (!response.ok) return res.status(response.status === 401 ? 503 : 502).json({ error: result.detail ?? 'Market analysis failed.' });
        return res.status(200).json({ ...result, symbol, mode: 'demo-analysis-only', execution_enabled: false });
    } catch {
        return res.status(503).json({ error: 'Cannot reach the secure MT5 bridge.' });
    }
}
