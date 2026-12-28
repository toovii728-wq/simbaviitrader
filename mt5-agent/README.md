# MyG Forex AI — Deriv MT5 Bridge (Demo Analysis Phase)

This Windows-only service connects to a Deriv MT5 demo terminal. It reads account metadata, Market Watch symbols, and completed M15/H1 candles for read-only signal analysis.

## Signal rules

- H1 EMA 20/50 confirms the higher-timeframe trend.
- M15 EMA 20/50, RSI 14, and ATR 14 are used for entry filtering and volatility-based levels.
- Only completed candles are analysed; the currently forming candle is excluded.
- The engine returns BUY, SELL, or WAIT with an entry reference, ATR-based stop loss, and 2R take-profit reference.
- This is a deterministic technical-rules engine, not a trained or self-learning AI model.
- No endpoint places, modifies, or closes trades. The 1% risk field is a target setting only; lot-size calculation and execution controls are not implemented yet.

## Safety

- Use the Deriv MT5 Demo account only during development and validation.
- Keep MT5 credentials and MT5_AGENT_API_KEY on the Windows host only. Never put them in browser code, Git, or chat.
- Set a long random MT5_AGENT_API_KEY before enabling the analysis endpoint.
- Keep the service bound to localhost and expose it only through HTTPS plus an authenticated reverse proxy. CORS is not authentication.
- Do not expose /mt5/status publicly without an authentication layer; it returns account metadata.
- The analysis endpoint returns 503 if MT5_AGENT_API_KEY is missing and 401 if the supplied X-Agent-Key is invalid.

## Windows host setup

1. Install Deriv MT5 Desktop and sign in to the Deriv-Demo account.
2. Install 64-bit Python supported by the MetaTrader5 package.
3. Create a virtual environment and install requirements.txt.
4. Set these environment variables on the Windows host only:
   - MT5_LOGIN
   - MT5_PASSWORD
   - MT5_SERVER (exact server label shown by Deriv)
   - MT5_AGENT_API_KEY (long random secret)
   - MT5_TERMINAL_PATH (optional full path to terminal64.exe)
   - DASHBOARD_ORIGINS (exact MyG production origin)
5. Start Uvicorn on localhost:8787.
6. Configure an HTTPS reverse proxy with authentication before allowing dashboard access.
7. Do not place MT5_AGENT_API_KEY in NEXT_PUBLIC_* variables; browser-visible secrets are not safe.

## Endpoints

- GET /health — service health.
- GET /mt5/status — account and visible-symbol metadata; protect it behind authentication.
- GET /mt5/analyse/{symbol} — protected read-only M15/H1 signal analysis. Requires X-Agent-Key and exact broker symbol spelling, including any suffix.

## Validation still required

- Run Python unit tests and static checks.
- Verify actual broker symbol names, candle history, and indicator output on the user's demo terminal.
- Add secure dashboard-to-bridge authentication without exposing the API key in the browser.
- Implement lot sizing from broker contract details and the actual stop distance.
- Add backtesting, forward demo testing, trade journal, daily loss limits, and a reviewed execution gate before any order-placement code is considered.

No live trading is enabled.
