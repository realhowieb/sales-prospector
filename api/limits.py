"""Simple per-person rate limits (one API instance, in memory), for actions worth guessing or hammering."""
from __future__ import annotations

import threading
import time
from collections import deque

from fastapi import HTTPException

_hits: dict[str, deque] = {}
_lock = threading.Lock()


def limit(key: str, max_calls: int, per_seconds: float, message: str = "Too many tries. Wait a few minutes and try again.") -> None:
    """Allow `max_calls` per `per_seconds` for `key`; raise 429 past that."""
    now = time.time()
    with _lock:
        q = _hits.setdefault(key, deque())
        while q and now - q[0] > per_seconds:
            q.popleft()
        if len(q) >= max_calls:
            raise HTTPException(429, message)
        q.append(now)


def reset() -> None:
    with _lock:
        _hits.clear()
