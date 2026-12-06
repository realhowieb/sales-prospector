"""`requests`, with one retry when Supabase has a hiccup, and its error text in the logs.

Modules that talk to Supabase do `from api import supa_http as requests`, so their calls and the tests
that patch `<module>.requests.get` stay as they are. Calls to anything that isn't Supabase
(Stripe, Overpass, city data) pass straight through.

Supabase occasionally refuses a request it would accept a moment later: a 401 for a valid server key,
or a 5xx from its gateway. Such a request is tried once more after a short pause when that's safe:
  * a 401 on a server-key call (apikey == bearer). Supabase rejects it before running anything, so even
    an insert can be repeated. A 401 for a user's own token is a real "signed out" and isn't retried;
  * a 5xx or a dropped connection on a request that can be repeated without doubling anything
    (reads, deletes, updates, upserts that merge or ignore duplicates).
Whatever still fails is logged with Supabase's own message, so the error in Sentry says why.
"""
from __future__ import annotations

import logging
import time
from typing import Any
from urllib.parse import urlsplit

import requests as _requests
from requests import ConnectionError, HTTPError, RequestException, Response, Timeout, exceptions  # noqa: F401

log = logging.getLogger("supabase")

SUPABASE_PATHS = ("/rest/v1/", "/auth/v1/", "/storage/v1/")
REPEATABLE = {"GET", "HEAD", "OPTIONS", "PUT", "PATCH", "DELETE"}
RETRY_PAUSE_S = 0.3


def _supabase(url: str) -> bool:
    return any(p in url for p in SUPABASE_PATHS)


def _headers(kwargs: dict) -> dict:
    return {str(k).lower(): str(v) for k, v in (kwargs.get("headers") or {}).items()}


def _server_key(h: dict) -> bool:
    key = h.get("apikey", "")
    return bool(key) and h.get("authorization", "") == f"Bearer {key}"


def _repeatable(method: str, h: dict) -> bool:
    if method in REPEATABLE:
        return True
    prefer = h.get("prefer", "")
    return method == "POST" and ("resolution=merge-duplicates" in prefer or "resolution=ignore-duplicates" in prefer)


def _gateway_error(status: int) -> bool:
    return status in (500, 502, 503, 504) or 520 <= status <= 530


def _where(method: str, url: str) -> str:
    return f"{method} {urlsplit(url).path}"   # no query string: it holds user ids and filters


def _body(r: Response) -> str:
    try:
        return (r.text or "")[:300]
    except Exception:
        return ""


def _should_retry(method: str, h: dict, r: Response) -> bool:
    if r.status_code == 401:
        return _server_key(h)
    return _gateway_error(r.status_code) and _repeatable(method, h)


def request(method: str, url: str, **kwargs: Any) -> Response:
    method = method.upper()
    if not _supabase(url):
        return _requests.request(method, url, **kwargs)
    h = _headers(kwargs)
    try:
        r = _requests.request(method, url, **kwargs)
    except (ConnectionError, Timeout) as exc:
        if not _repeatable(method, h):
            raise
        log.warning("Supabase %s didn't answer (%s); trying once more", _where(method, url), type(exc).__name__)
        time.sleep(RETRY_PAUSE_S)
        return _requests.request(method, url, **kwargs)
    if _should_retry(method, h, r):
        log.warning("Supabase %s returned %s; trying once more: %s", _where(method, url), r.status_code, _body(r))
        time.sleep(RETRY_PAUSE_S)
        r = _requests.request(method, url, **kwargs)
    if r.status_code >= 500 or (r.status_code == 401 and _server_key(h)):
        log.warning("Supabase %s returned %s: %s", _where(method, url), r.status_code, _body(r))
    return r


def get(url: str, **kwargs: Any) -> Response:
    return request("GET", url, **kwargs)


def post(url: str, **kwargs: Any) -> Response:
    return request("POST", url, **kwargs)


def put(url: str, **kwargs: Any) -> Response:
    return request("PUT", url, **kwargs)


def patch(url: str, **kwargs: Any) -> Response:
    return request("PATCH", url, **kwargs)


def delete(url: str, **kwargs: Any) -> Response:
    return request("DELETE", url, **kwargs)


def head(url: str, **kwargs: Any) -> Response:
    return request("HEAD", url, **kwargs)
