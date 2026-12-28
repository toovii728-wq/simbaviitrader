# MyG Forex AI — Deriv MT5 Bridge (Phase 1)

This Windows-only service connects to a Deriv MT5 demo terminal and exposes read-only account and Market Watch information to the MyG dashboard.

## Safety scope

- Phase 1 is read-only: health, account details, and visible symbols.
- No order placement, modification, or closing endpoints exist.
- Keep the MT5 password only in the VPS environment, never in the browser or Git.
- Use a demo account while validating connectivity and symbol names.
- Do not expose this API publicly without HTTPS and an authentication or reverse-proxy layer.

## Windows VPS setup

1. Install the Deriv MT5 desktop terminal and sign in to the demo account.
2. Install 64-bit Python supported by the MetaTrader5 package.
3. Create a virtual environment and install dependencies from requirements.txt.
4. Set these environment variables on the VPS only:
   - MT5_LOGIN
   - MT5_PASSWORD
   - MT5_SERVER (copy the exact server label shown by Deriv)
   - MT5_TERMINAL_PATH (optional full path to terminal64.exe)
   - DASHBOARD_ORIGINS (the exact MyG production origin)
5. Start the service on localhost:8787 using Uvicorn.
6. Put the service behind an HTTPS reverse proxy with authentication before allowing the hosted dashboard to access it.
7. Set NEXT_PUBLIC_MT5_AGENT_URL in the MyG web app to the HTTPS bridge URL and redeploy.

## Verification

- GET /health should return ok: true.
- GET /mt5/status should report connected: true, the expected demo login/server, account currency, balance/equity, and available symbols.
- Confirm exact broker symbol names for major FX pairs and Gold; broker symbols can have suffixes.
- This phase does not enable trading. Order execution requires a separate reviewed risk gate, demo test suite, and explicit enablement.

## VPS sizing

For one MT5 terminal plus a lightweight Python bridge, start with 4 GB RAM and 2 vCPU. If running a browser, multiple terminals, or heavier analytics on the same VPS, use 8 GB RAM or more.
