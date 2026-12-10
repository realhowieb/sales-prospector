"""Daily health check on the lead data sources (run by the daily scheduler, see main.py).

When a city changes its export (Palo Alto's dates went from 12/07/2026 to 12/7/26 in Dec 2026), the app
quietly showed "Nothing found" until a rep noticed in the field. Each morning this asks every source for
recent leads and flags any that errors or comes back with fewer than it normally has. A problem is logged
as an error (Sentry captures it) and, when HEALTH_ALERT_EMAIL is set, emailed.
"""
from __future__ import annotations

import html
import logging
import time
from dataclasses import dataclass
from typing import Callable

log = logging.getLogger("health")


@dataclass(frozen=True)
class Check:
    name: str  # what a person calls it: "Palo Alto permits"
    count: Callable[[], int]  # recent leads it gives now
    least: int  # fewer than this means something's wrong (normal is well above)
    where: str = ""  # what to look at when it breaks


def run(checks: list[Check]) -> list[dict]:
    out = []
    for c in checks:
        t = time.monotonic()
        try:
            n = int(c.count())
            status = "ok" if n >= c.least else "low"
            detail = "" if status == "ok" else f"{n} found; normally at least {c.least}"
        except Exception as exc:  # noqa: BLE001 — one broken source mustn't hide the others
            n, status = 0, "error"
            detail = str(getattr(exc, "detail", "") or exc or type(exc).__name__)[:300]
        out.append({"source": c.name, "status": status, "count": n, "detail": detail, "where": c.where,
                    "seconds": round(time.monotonic() - t, 1)})
    return out


def problems(results: list[dict]) -> list[dict]:
    return [r for r in results if r["status"] != "ok"]


def message(results: list[dict]) -> tuple[str, str, str]:
    """Subject, plain text and HTML for the alert email."""
    bad = problems(results)
    subject = f"FirstKnock: {len(bad)} lead source{'' if len(bad) == 1 else 's'} need{'s' if len(bad) == 1 else ''} a look"
    lines = [f"- {r['source']}: {'ERROR' if r['status'] == 'error' else 'too few'} ({r['detail']})"
             + (f"\n  Check: {r['where']}" if r["where"] else "") for r in bad]
    ok = [f"{r['source']} ({r['count']})" for r in results if r["status"] == "ok"]
    text = ("This morning's check of FirstKnock's lead data found a problem. Reps will see fewer or no leads "
            "from these until it's fixed:\n\n" + "\n".join(lines)
            + (f"\n\nWorking normally: {', '.join(ok)}." if ok else "") + "\n")
    rows = "".join(
        f"<li><b>{html.escape(r['source'])}</b>: {'error' if r['status'] == 'error' else 'too few'} "
        f"({html.escape(r['detail'])}){'<br><small>Check: ' + html.escape(r['where']) + '</small>' if r['where'] else ''}</li>"
        for r in bad)
    body = (f"<p>This morning's check of FirstKnock's lead data found a problem. Reps will see fewer or no leads "
            f"from these until it's fixed:</p><ul>{rows}</ul>"
            + (f"<p style='color:#666'>Working normally: {html.escape(', '.join(ok))}.</p>" if ok else ""))
    return subject, text, body


def report(results: list[dict], send: Callable[[str, str, str], None] | None, dry_run: bool = False) -> dict:
    """Log problems as errors (Sentry), email them if there's somewhere to send, and sum up for the scheduler."""
    bad = problems(results)
    for r in bad:
        log.error("Lead source %s: %s (%s)", r["source"], r["status"], r["detail"])
    emailed = False
    if bad and send and not dry_run:
        try:
            send(*message(results))
            emailed = True
        except Exception as exc:  # noqa: BLE001 — Sentry still has it
            log.error("Lead source alert email failed: %s", getattr(exc, "detail", exc))
    return {"ok": len(results) - len(bad), "problems": [r["source"] for r in bad], "emailed": emailed, "results": results}
