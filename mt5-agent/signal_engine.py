"""Deterministic M15/H1 signal rules for the MyG Forex AI demo phase.

This module analyses completed candles only. It does not place, modify, or close trades.
"""
from __future__ import annotations

from typing import Any


def _ema(values: list[float], period: int) -> float:
    if len(values) < period:
        raise ValueError(f"At least {period} values are required for EMA")
    alpha = 2.0 / (period + 1)
    result = sum(values[:period]) / period
    for value in values[period:]:
        result = alpha * value + (1 - alpha) * result
    return result


def _rsi(values: list[float], period: int = 14) -> float:
    if len(values) <= period:
        raise ValueError(f"At least {period + 1} closes are required for RSI")
    gains = []
    losses = []
    for previous, current in zip(values[:-1], values[1:]):
        change = current - previous
        gains.append(max(change, 0.0))
        losses.append(max(-change, 0.0))
    avg_gain = sum(gains[:period]) / period
    avg_loss = sum(losses[:period]) / period
    for gain, loss in zip(gains[period:], losses[period:]):
        avg_gain = (avg_gain * (period - 1) + gain) / period
        avg_loss = (avg_loss * (period - 1) + loss) / period
    if avg_loss == 0:
        return 100.0
    relative_strength = avg_gain / avg_loss
    return 100.0 - (100.0 / (1.0 + relative_strength))


def _atr(rates: list[dict[str, Any]], period: int = 14) -> float:
    if len(rates) <= period:
        raise ValueError(f"At least {period + 1} candles are required for ATR")
    true_ranges = []
    for previous, current in zip(rates[:-1], rates[1:]):
        high = float(current["high"])
        low = float(current["low"])
        previous_close = float(previous["close"])
        true_ranges.append(max(high - low, abs(high - previous_close), abs(low - previous_close)))
    value = sum(true_ranges[:period]) / period
    for true_range in true_ranges[period:]:
        value = (value * (period - 1) + true_range) / period
    return value


def analyse_market(m15_rates: list[dict[str, Any]], h1_rates: list[dict[str, Any]]) -> dict[str, Any]:
    """Return BUY/SELL/WAIT using H1 trend confirmation and M15 entry filters."""
    if len(m15_rates) < 60 or len(h1_rates) < 60:
        return {"signal": "WAIT", "reason": "Not enough candle history; need at least 60 candles per timeframe."}

    # Exclude the currently forming candle to avoid signals changing mid-candle.
    m15 = m15_rates[:-1]
    h1 = h1_rates[:-1]
    m15_closes = [float(candle["close"]) for candle in m15]
    h1_closes = [float(candle["close"]) for candle in h1]

    h1_fast, h1_slow = _ema(h1_closes, 20), _ema(h1_closes, 50)
    m15_fast, m15_slow = _ema(m15_closes, 20), _ema(m15_closes, 50)
    rsi = _rsi(m15_closes)
    atr = _atr(m15)
    last_close = m15_closes[-1]

    trend_up = h1_fast > h1_slow
    trend_down = h1_fast < h1_slow
    entry_up = m15_fast > m15_slow and last_close > m15_fast and 52 <= rsi <= 70
    entry_down = m15_fast < m15_slow and last_close < m15_fast and 30 <= rsi <= 48

    if trend_up and entry_up:
        direction = "BUY"
        stop_loss = last_close - (1.5 * atr)
        take_profit = last_close + (3.0 * atr)
        reason = "H1 uptrend confirmed; M15 momentum and RSI support a BUY setup."
    elif trend_down and entry_down:
        direction = "SELL"
        stop_loss = last_close + (1.5 * atr)
        take_profit = last_close - (3.0 * atr)
        reason = "H1 downtrend confirmed; M15 momentum and RSI support a SELL setup."
    else:
        direction = "WAIT"
        stop_loss = None
        take_profit = None
        reason = "M15 entry conditions and H1 trend are not aligned."

    return {
        "signal": direction,
        "timeframes": {"entry": "M15", "trend": "H1"},
        "entry": last_close,
        "stop_loss": stop_loss,
        "take_profit": take_profit,
        "rsi_14": round(rsi, 2),
        "atr_14": atr,
        "h1_trend": "UP" if trend_up else "DOWN" if trend_down else "FLAT",
        "reason": reason,
        "risk_percent": 1.0,
        "execution_enabled": False,
    }
