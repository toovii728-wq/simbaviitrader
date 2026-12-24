"""Read-only Deriv MT5 bridge. This phase never places or closes orders."""
import os
from contextlib import asynccontextmanager
import MetaTrader5 as mt5
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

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

app = FastAPI(title="MyG Forex AI MT5 Bridge", version="0.1.0", lifespan=lifespan)
origins = [value.strip() for value in os.getenv("DASHBOARD_ORIGINS", "").split(",") if value.strip()]
app.add_middleware(CORSMiddleware, allow_origins=origins, allow_credentials=False, allow_methods=["GET"], allow_headers=["Accept"])

@app.get("/health")
def health():
    return {"ok": True, "service": "myg-mt5-bridge", "mode": "read-only"}

@app.get("/mt5/status")
def mt5_status():
    if not mt5.terminal_info() and not connect_mt5():
        return {"connected": False, "message": "MT5 terminal is not connected or credentials are not configured."}
    account = mt5.account_info()
    if account is None:
        return {"connected": False, "message": f"MT5 account unavailable: {mt5.last_error()}"}
    symbols = mt5.symbols_get()
    visible = [item.name for item in (symbols or []) if item.visible]
    return {"connected": True, "message": "Connected to MT5. Read-only account and symbol data loaded.",
        "account": {"login": account.login, "server": account.server, "currency": account.currency,
        "balance": round(account.balance, 2), "equity": round(account.equity, 2)},
        "symbols": visible, "trade_allowed": bool(account.trade_allowed), "mode": "read-only"}
