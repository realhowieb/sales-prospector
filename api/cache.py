"""Tiny in-process TTL cache (one API instance; good enough for public data feeds).

Memory is bounded: the free Render instance has 512 MB, and every search (each Discover query, each
territory) makes its own key. Expired entries are swept out every minute, the "last good" copies kept for
busy map servers are dropped after `KEEP_MAX`, and both stores are capped by entry count. Without this,
entries piled up until a big job (the morning email) pushed the process over the limit and it was killed.
"""
from __future__ import annotations

import ctypes
import gc
import threading
import time
from typing import Any, Callable

MAX_ENTRIES = 300       # fresh values (sign-ins, feeds, searches)
MAX_GOOD = 120          # last-good fallbacks; these can be large map-server responses
KEEP_MAX = 7 * 86400    # no caller keeps a fallback longer than this
SWEEP_EVERY = 60

_store: dict[Any, tuple[float, Any]] = {}
_locks: dict[Any, threading.Lock] = {}
_guard = threading.Lock()
_last_sweep = 0.0


def _release_memory() -> None:
    """Hand freed memory back to the OS (glibc keeps it otherwise, and Render counts it)."""
    gc.collect()
    try:
        ctypes.CDLL("libc.so.6").malloc_trim(0)
    except (OSError, AttributeError):  # not Linux/glibc (local dev on a Mac)
        pass


def sweep(now: float | None = None, force: bool = False) -> int:
    """Drop expired and surplus entries. Runs at most once a minute unless forced; returns how many went."""
    global _last_sweep
    now = time.time() if now is None else now
    if not force and now - _last_sweep < SWEEP_EVERY:
        return 0
    _last_sweep = now
    dropped = 0
    with _guard:
        for key in [k for k, (exp, _) in list(_store.items()) if exp <= now]:
            _store.pop(key, None)
            dropped += 1
        if len(_store) > MAX_ENTRIES:  # keep the ones that stay fresh longest
            for key, _ in sorted(list(_store.items()), key=lambda kv: kv[1][0])[: len(_store) - MAX_ENTRIES]:
                _store.pop(key, None)
                dropped += 1
        for key in [k for k, (at, _) in list(_good.items()) if now - at > KEEP_MAX]:
            _good.pop(key, None)
            dropped += 1
        if len(_good) > MAX_GOOD:  # keep the newest
            for key, _ in sorted(list(_good.items()), key=lambda kv: kv[1][0])[: len(_good) - MAX_GOOD]:
                _good.pop(key, None)
                dropped += 1
        for key in [k for k in list(_stale) if k not in _good]:
            _stale.pop(key, None)
        for key in [k for k, lock in list(_locks.items()) if k not in _store and k not in _good and not lock.locked()]:
            _locks.pop(key, None)
    if dropped:
        _release_memory()
    return dropped


def stats() -> dict:
    return {"entries": len(_store), "fallbacks": len(_good), "locks": len(_locks)}


def cached(key: Any, ttl: float, compute: Callable[[], Any]) -> Any:
    """Return a fresh cached value or compute it once (concurrent callers wait, not duplicate)."""
    now = time.time()
    sweep(now)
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
    _locks.clear()


_good: dict[Any, tuple[float, Any]] = {}   # the last good value per key, kept after it expires


def cached_or_stale(key: Any, ttl: float, compute: Callable[[], Any], keep: float = 7 * 86400,
                    retry_after: float = 300) -> tuple[Any, float | None]:
    """(value, None) when fresh. When computing fails (the free map servers are busy), (the last good value,
    when it was fetched), if it's no older than `keep`; it's then served for `retry_after` seconds before trying
    again, so a busy server isn't hammered. With nothing to fall back on, the error is raised as before."""
    now = time.time()
    sweep(now)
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
