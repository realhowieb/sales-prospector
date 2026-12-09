"""Tiny in-process TTL cache (one API instance; good enough for public data feeds)."""
from __future__ import annotations

import threading
import time
from typing import Any, Callable

_store: dict[Any, tuple[float, Any]] = {}
_locks: dict[Any, threading.Lock] = {}
_guard = threading.Lock()


def cached(key: Any, ttl: float, compute: Callable[[], Any]) -> Any:
    """Return a fresh cached value or compute it once (concurrent callers wait, not duplicate)."""
    now = time.time()
    hit = _store.get(key)
    if hit and hit[0] > now:
        return hit[1]
    with _guard:
        lock = _locks.setdefault(key, threading.Lock())
    with lock:
        hit = _store.get(key)
        if hit and hit[0] > time.time():
            return hit[1]
        value = compute()
        _store[key] = (time.time() + ttl, value)
        return value


def clear() -> None:
    _store.clear()
    _good.clear()
    _stale.clear()


_good: dict[Any, tuple[float, Any]] = {}   # the last good value per key, kept after it expires


def cached_or_stale(key: Any, ttl: float, compute: Callable[[], Any], keep: float = 7 * 86400,
                    retry_after: float = 300) -> tuple[Any, float | None]:
    """(value, None) when fresh. When computing fails (the free map servers are busy), (the last good value,
    when it was fetched), if it's no older than `keep`; it's then served for `retry_after` seconds before trying
    again, so a busy server isn't hammered. With nothing to fall back on, the error is raised as before."""
    now = time.time()
    hit = _store.get(key)
    if hit and hit[0] > now:
        return hit[1], _stale.get(key)
    with _guard:
        lock = _locks.setdefault(key, threading.Lock())
    with lock:
        hit = _store.get(key)
        if hit and hit[0] > time.time():
            return hit[1], _stale.get(key)
        try:
            value = compute()
        except Exception:
            good = _good.get(key)
            if not good or time.time() - good[0] > keep:
                raise
            _store[key] = (time.time() + retry_after, good[1])
            _stale[key] = good[0]
            return good[1], good[0]
        _store[key] = (time.time() + ttl, value)
        _good[key] = (time.time(), value)
        _stale.pop(key, None)
        return value, None


_stale: dict[Any, float] = {}   # keys currently served from an older good value -> when that value was fetched
