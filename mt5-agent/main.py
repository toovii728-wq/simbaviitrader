"""Read-only Deriv MT5 bridge. This phase never places or closes orders."""
import os
from contextlib import asynccontextmanager

import MetaTrader5 as mt5
from fastapi import FastAPI, Header, HTTPException
from fastapi.middleware.cors import CORSMiddleware

from signal_engine import analyse_market


def connect_mt5() -> bool:
    login, password, server = os.getenv("MT5_LOGIN"), os.getenv("MT5_PASSWORD"), os.getenv("MT5_SERVER")
    terminal_path = os.getenv("MT5_TERMINAL_PATH")
    if not login or not password or not server:
        return False
    kwargs = {"login": int(login), "password": password, "server": server}
    if terminal_path:
        kwargs["path"] = terminal_path
    return bool(mt5.initialize(**kwargs))


@asynccontextmanager
async def lifespan(app: FastAPI):
    connect_mt5()
    yield
    mt5.shutdown()


app = FastAPI(title="MyG Forex AI MT5 Bridge", version="0.2.0", lifespan=lifespan)
origins = [value.strip() for value in os.getenv("DASHBOARD_ORIGINS", "").split(",") if value.strip()]
app.add_middleware(
    CORSMiddleware,
    allow_origins=origins,
    allow_credentials=False,
    allow_methods=["GET"],
    allow_headers=["Accept", "X-Agent-Key"],
)


def require_agent_key(provided_key: str | None) -> None:
    expected_key = os.getenv("MT5_AGENT_API_KEY")
    if not expected_key:
        raise HTTPException(status_code=503, detail="MT5 analysis endpoint is not configured securely.")
    if provided_key != expected_key:
        raise HTTPException(status_code=401, detail="Unauthorized.")


def ensure_mt5_connection() -> None:
    if not mt5.terminal_info() and not connect_mt5():
        raise HTTPException(status_code=503, detail="MT5 terminal is not connected.")


def get_rates(symbol: str, timeframe: int, count: int = 120) -> list[dict]:
    rates = mt5.copy_rates_from_pos(symbol, timeframe, 0, count)
    if rates is None or len(rates) < 60:
        raise HTTPException(status_code=422, detail=f"Not enough candle data for {symbol}. Check the exact broker symbol.")
    return [
        {"time": int(row["time"]), "open": float(row["open"]), "high": float(row["high"]),
         "low": float(row["low"]), "close": float(row["close"])}
        for row in rates
    ]


@app.get("/health")
def health():
    return {"ok": True, "service": "myg-mt5-bridge", "mode": "read-only"}


@app.get("/mt5/status")
def mt5_status(x_agent_key: str | None = Header(default=None)):
    # Account metadata must never be exposed by an unauthenticated status route.
    require_agent_key(x_agent_key)
    ensure_mt5_connection()
    account = mt5.account_info()
    if account is None:
        raise HTTPException(status_code=503, detail=f"MT5 account unavailable: {mt5.last_error()}")
    symbols = mt5.symbols_get()
    visible = [item.name for item in (symbols or []) if item.visible]
    return {
        "connected": True,
        "message": "Connected to MT5. Read-only account and symbol data loaded.",
        "account": {"server": account.server, "currency": account.currency},
        "symbols": visible,
        "trade_allowed": bool(account.trade_allowed),
        "mode": "read-only",
    }


@app.get("/mt5/analyse/{symbol}")
def analyse_symbol(symbol: str, x_agent_key: str | None = Header(default=None)):
    """Analyse completed M15 candles with H1 trend confirmation; never places orders."""
    require_agent_key(x_agent_key)
    ensure_mt5_connection()
    if not mt5.symbol_select(symbol, True):
        raise HTTPException(status_code=404, detail=f"Symbol {symbol} is not available in Market Watch.")
    m15 = get_rates(symbol, mt5.TIMEFRAME_M15)
    h1 = get_rates(symbol, mt5.TIMEFRAME_H1)
    result = analyse_market(m15, h1)
    return {"symbol": symbol, **result, "mode": "demo-analysis-only"}
