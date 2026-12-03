"""Persist and read collector runs, including API calls and new rows."""

from __future__ import annotations

import json
from collections import Counter
from dataclasses import asdict
from datetime import datetime, timezone

from collector.http import ApiCall


def record_run(con, *, job: str, started: datetime, finished: datetime, status: str,
               requests: int, rows: int, errors: int, message: str,
               calls: list[ApiCall], additions: dict[str, int]) -> None:
    run_id = con.execute(
        """INSERT INTO job_runs (job, started_at, finished_at, status, requests,
                                 rows_written, errors, message)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id""",
        [job, started, finished, status, requests, rows, errors, message[:2000]],
    ).fetchone()[0]
    unknown = any(call.outcomes[-1:] == ["OK"] and call.entries is None for call in calls)
    entries = None if unknown else sum(call.entries or 0 for call in calls)
    con.execute(
        "INSERT INTO job_run_details VALUES (?, ?, ?, ?, ?)",
        [run_id, entries, sum(additions.values()), json.dumps(additions),
         json.dumps([asdict(call) for call in calls])],
    )


def _has_details(con) -> bool:
    """An older, read-only database can still show all its run summaries."""
    return con.execute(
        """SELECT EXISTS (SELECT 1 FROM information_schema.tables
                          WHERE table_schema = 'main' AND table_name = 'job_run_details')"""
    ).fetchone()[0]


def list_runs(con, *, job: str | None, status: str | None, before: int | None,
              limit: int) -> dict:
    params = []
    clauses = []
    for column, value, op in (("job", job, "="), ("status", status, "="), ("id", before, "<")):
        if value is not None:
            clauses.append(f"r.{column} {op} ?")
            params.append(value)
    where = "WHERE " + " AND ".join(clauses) if clauses else ""
    details = _has_details(con)
    fields = "d.entries_retrieved, d.rows_added" if details else "NULL, NULL"
    join = "LEFT JOIN job_run_details d ON d.run_id = r.id" if details else ""
    rows = con.execute(
        f"""WITH recent AS (
                SELECT * FROM job_runs r {where} ORDER BY r.id DESC LIMIT ?
            )
            SELECT r.id, r.job, r.started_at, r.finished_at, r.status, r.requests,
                   r.rows_written, r.errors, r.message, {fields}
            FROM recent r {join}
            ORDER BY r.id DESC""", [*params, limit + 1],
    ).fetchall()
    return {
        "runs": [
            {"id": run_id, "job": job_name, "started": _iso(started), "finished": _iso(finished),
             "seconds": round((finished - started).total_seconds(), 1)
             if started and finished else None,
             "status": outcome, "requests": requests, "rows": written, "errors": errors,
             "message": message or None, "entries": entries, "added": added}
            for (run_id, job_name, started, finished, outcome, requests, written, errors,
                 message, entries, added) in rows[:limit]
        ],
        "next_before": rows[limit - 1][0] if len(rows) > limit else None,
    }


def run_details(con, run_id: int, *, offset: int, limit: int) -> dict | None:
    if not _has_details(con):
        return None
    row = con.execute("SELECT additions, calls FROM job_run_details WHERE run_id = ?",
                      [run_id]).fetchone()
    if row is None:
        return None
    calls = json.loads(row[1])
    endpoints = Counter(call["endpoint"] for call in calls)
    return {
        "additions": json.loads(row[0]),
        "endpoints": dict(endpoints),
        "calls": calls[offset:offset + limit],
        "total_calls": len(calls),
        "next_offset": offset + limit if offset + limit < len(calls) else None,
    }


def _iso(t: datetime | None) -> str | None:
    return t.astimezone(timezone.utc).isoformat(timespec="seconds") if t else None
