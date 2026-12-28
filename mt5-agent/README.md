# MyG Forex AI — Deriv MT5 Bridge (Demo Analysis Phase)

This is a read-only Demo analysis system. The Windows MT5 host reads completed M15/H1 candles and returns BUY, SELL, or WAIT signals. No endpoint places, modifies, or closes trades.

## Signal rules
- H1 EMA 20/50 confirms the higher-timeframe trend.
- M15 EMA 20/50, RSI 14, and ATR 14 are used for entry filtering and reference stop-loss / take-profit levels.
- Only completed candles are analysed; the currently forming candle is excluded.
- The engine is deterministic technical analysis, not a trained or self-learning AI model.
- 1% is a requested risk target only. Lot sizing and order execution are not implemented.

## Secure architecture
- Browser calls only the same-origin Vercel routes: `/api/forex-ai/status` and `/api/forex-ai/analyse/{symbol}`.
- Vercel server-side functions forward requests to the HTTPS MT5 bridge and attach `X-Agent-Key`.
- The browser never receives `MT5_AGENT_API_KEY`, MT5 login, or MT5 password.
- The status endpoint requires the agent key and returns only the server, currency, and visible symbols; it does not return account login, balance, or equity.
- The proxy allows only EURUSD, GBPUSD, USDJPY, and XAUUSD base markets. It resolves a broker suffix only when there is exactly one matching Market Watch symbol.
- Set these Vercel environment variables as Sensitive/Encrypted for Preview and Production:
  - `FOREX_MT5_BRIDGE_URL`: public HTTPS base URL of the authenticated bridge, without a trailing path.
  - `MT5_AGENT_API_KEY`: same long random key configured on the Windows MT5 host.
- Never use a `NEXT_PUBLIC_*` prefix for either secret.

## Windows MT5 host
1. Use a Windows machine with Deriv MT5 Desktop installed and signed in to the Deriv-Demo account.
2. Install 64-bit Python and the packages in `requirements.txt`.
3. Set host-only environment variables: `MT5_LOGIN`, `MT5_PASSWORD`, `MT5_SERVER`, `MT5_AGENT_API_KEY`, and optional `MT5_TERMINAL_PATH`.
4. Start Uvicorn bound to localhost, port 8787.
5. Put an HTTPS reverse proxy in front of the service. Allow only the Vercel server-side proxy to reach it; do not expose the MT5 agent directly to browsers or the public internet.
6. Configure the two encrypted Vercel environment variables above and redeploy Preview.

## Bridge endpoints
- `GET /health` — basic service health.
- `GET /mt5/status` — protected connection and visible-symbol status.
- `GET /mt5/analyse/{symbol}` — protected read-only M15/H1 analysis.

## Validation and safety gates
- Confirm the actual Deriv Demo terminal is connected and the exact broker symbol names are visible.
- Run unit tests and compare signals against MT5 charts.
- Backtest and forward-test on Demo before considering any execution feature.
- Implement broker-aware lot sizing from tick value, contract size, stop distance, and account currency.
- Add trade journal, daily loss limits, slippage checks, and a manual approval gate before order placement is ever enabled.
- Never switch to Live automatically. No live trading is enabled by this build.
