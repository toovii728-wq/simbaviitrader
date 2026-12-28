type ApiRequest = { method?: string };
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
    const config = bridgeConfig();
    if (!config) return res.status(503).json({ connected: false, error: 'Secure MT5 bridge is not configured.' });
    try {
        const upstream = await fetch(`${config.base}/mt5/status`, {
            headers: { 'X-Agent-Key': config.key, Accept: 'application/json' },
            signal: AbortSignal.timeout(10000),
            cache: 'no-store',
        });
        if (!upstream.ok) return res.status(upstream.status === 401 ? 503 : 502).json({ connected: false, error: 'MT5 bridge is unavailable or its authentication is not configured.' });
        const data: any = await upstream.json();
        return res.status(200).json({
            connected: Boolean(data.connected),
            mode: 'read-only',
            server: data.account?.server ?? null,
            currency: data.account?.currency ?? null,
            symbols: Array.isArray(data.symbols) ? data.symbols : [],
        });
    } catch {
        return res.status(503).json({ connected: false, error: 'Cannot reach the secure MT5 bridge.' });
    }
}
