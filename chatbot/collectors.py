"""The collectors, run and steered from the admin page (`/admin`, chatbot/routes/collectors.py).

One `Collectors` per server holds:

- the full collector (collector/scheduler.py) on a thread of this process. It makes a pass every
  `tick_s` while collection is on, and runs a job straight away when the page asks ("Run now").
- the recorder's pause: the chatbot keeps what its pages fetch (chatbot/memory.py).
- the report the page draws: every job in plain words (collector/catalog.py), the source it
  reads (chatbot/sources.py), its switch and cadence, its last run, and the request budget.

What the page changes is saved in collector/controls.py's file beside the database, so it
outlasts a restart, and a `collector run` from Task Scheduler or Docker obeys it too. Two
collectors never poll at once: a pass holds the database's run lock, and the other one waits.
"""

from __future__ import annotations

import inspect
import logging
import math
import os
import re
import subprocess
import threading
import time
from dataclasses import replace
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from collections.abc import Callable
from typing import TYPE_CHECKING, Any
from zoneinfo import ZoneInfo

import duckdb

from collector import controls, db, scheduler, sun
from collector import weather as wx
from collector.backfill import DEFAULT_TYPES, WHAT, BackfillOptions, run_backfill
from collector.catalog import COMMON_SETTINGS, GROUPS, JOB_INFO, SETTING_LABELS, UNRECORDED
from collector.config import Config, load_config
from collector.http import Client
from collector.jobs import JOBS, KNOWN_COUNTS
from collector.status import TABLES as STATUS_TABLES
from chatbot.collector_replay import CollectorReplay
from chatbot.memory import Unavailable
from chatbot.settings import ROOT
from chatbot.sources import SOURCES

if TYPE_CHECKING:
    from chatbot.memory import Memory

log = logging.getLogger(__name__)

SOURCE_BY_ID = {s.id: s for s in SOURCES}
RECENT = timedelta(minutes=15)  # a run this recent means some collector is at work
RETRY_S = 5.0  # how long a Run now waits when another collector holds the database
RUN_NOW_EVERY_S = 60.0  # Run now, once a minute per job at most
# Where "View the code" links point (a constant: never read from git, whose remote can hold a token).
REPO_URL = "https://github.com/CYENS/smart-nicosia-api-exploration"
TIME_COLUMNS = {table: col for table, col in STATUS_TABLES if col}

BACKFILL_MIN_REQUESTS = 10
BACKFILL_MAX_REQUESTS = 10_000
BACKFILL_DEFAULT_REQUESTS = 500
BACKFILL_EARLIEST = datetime(2022, 12, 1, tzinfo=timezone.utc)
BACKFILL_ORDER = ("traffic", "speed", "events", "telemetry")
TYPE_LABELS = {
    "Parking": "Parking bays",
    "Lighting": "Street lights",
    "Wastebin": "Waste bins",
    "smartsense": "Air stations",
    "InfoPoints": "Info screens",
    "Camera": "Traffic cameras",
}


class UnknownJob(KeyError):
    pass


class BackfillBusy(Exception):
    pass


def parse_backfill_options(body: dict[str, Any], now: datetime, tz_name: str
                           ) -> tuple[BackfillOptions, dict[str, Any]]:
    """Validate backfill request options from /admin and return (BackfillOptions, summary)."""
    raw_what = body.get("what")
    if raw_what is None:
        raw_what = ["traffic", "speed", "events"]
    if not isinstance(raw_what, list) or not raw_what or not all(
        isinstance(w, str) and w in WHAT for w in raw_what
    ):
        raise ValueError(f"what must be a non-empty list from {', '.join(WHAT)}")
    what = tuple(w for w in BACKFILL_ORDER if w in raw_what)

    raw_types = body.get("types")
    if raw_types is None:
        types = DEFAULT_TYPES
    else:
        if not isinstance(raw_types, list) or not all(
            isinstance(t, str) and t in DEFAULT_TYPES for t in raw_types
        ):
            raise ValueError(f"types must be chosen from {', '.join(DEFAULT_TYPES)}")
        if "telemetry" in what and not raw_types:
            raise ValueError("pick at least one sensor type for telemetry backfill")
        types = tuple(t for t in DEFAULT_TYPES if t in raw_types) if raw_types else DEFAULT_TYPES

    raw_since = body.get("since")
    if raw_since not in (None, ""):
        if not isinstance(raw_since, str):
            raise ValueError("since must be a YYYY-MM-DD date")
        try:
            d = date.fromisoformat(raw_since.strip())
        except ValueError:
            raise ValueError("since must be a valid YYYY-MM-DD date") from None
        since_dt = datetime(d.year, d.month, d.day, tzinfo=ZoneInfo(tz_name)).astimezone(timezone.utc)
        if since_dt >= now:
            raise ValueError("start date must be in the past")
        if since_dt < BACKFILL_EARLIEST:
            raise ValueError("history starts in December 2022")
        since_days: int | None = None
        since_label = d.isoformat()
    else:
        days = body.get("since_days", 30)
        if isinstance(days, bool) or not isinstance(days, int) or not 1 <= days <= 1500:
            raise ValueError("since_days must be an integer between 1 and 1500")
        since_dt = now - timedelta(days=days)
        if since_dt < BACKFILL_EARLIEST:
            raise ValueError("history starts in December 2022")
        since_days = days
        since_label = f"{days}d"

    max_req = body.get("max_requests", BACKFILL_DEFAULT_REQUESTS)
    if isinstance(max_req, bool) or not isinstance(max_req, int) or not (
        BACKFILL_MIN_REQUESTS <= max_req <= BACKFILL_MAX_REQUESTS
    ):
        raise ValueError(
            f"max_requests must be between {BACKFILL_MIN_REQUESTS} and {BACKFILL_MAX_REQUESTS}"
        )

    conc = body.get("concurrency", 1)
    if isinstance(conc, bool) or conc not in (1, 2):
        raise ValueError("concurrency must be 1 or 2")

    reset = body.get("reset", False)
    if not isinstance(reset, bool):
        raise ValueError("reset must be true or false")

    opts = BackfillOptions(
        since=since_dt,
        until=now,
        what=what,
        types=types,
        max_requests=max_req,
        concurrency=conc,
        reset=reset,
    )
    summary = {
        "what": list(what),
        "types": list(types),
        "since_days": since_days,
        "since": since_label,
        "max_requests": max_req,
        "concurrency": conc,
        "reset": reset,
    }
    return opts, summary


WEATHER_MIN_CALLS = 50


def parse_weather_backfill(body: dict[str, Any], today: date
                           ) -> tuple[wx.WeatherBackfillOptions, dict[str, Any]]:
    """Validate a weather backfill from /admin: {"first": "YYYY-MM-DD", "last": "YYYY-MM-DD"
    (default today), "air": bool, "redo": bool, "max_calls": int}. Days are UTC days."""
    def day(key: str, default: date | None) -> date:
        raw = body.get(key)
        if raw in (None, "") and default is not None:
            return default
        if not isinstance(raw, str):
            raise ValueError(f"{key} must be a YYYY-MM-DD date")
        try:
            return date.fromisoformat(raw.strip())
        except ValueError:
            raise ValueError(f"{key} must be a valid YYYY-MM-DD date") from None

    first, last = day("first", None), day("last", today)
    if first < wx.ERA5_FROM:
        raise ValueError(f"the weather archive starts on {wx.ERA5_FROM:%d %B %Y}")
    if last > today:
        raise ValueError("the last day can't be in the future")
    if first > last:
        raise ValueError("the first day comes after the last")
    flags = {}
    for key in ("air", "redo"):
        v = body.get(key, key == "air")
        if not isinstance(v, bool):
            raise ValueError(f"{key} must be true or false")
        flags[key] = v
    cap = body.get("max_calls", wx.DEFAULT_MAX_CALLS)
    if isinstance(cap, bool) or not isinstance(cap, int) or not (
            WEATHER_MIN_CALLS <= cap <= wx.MAX_CALLS_LIMIT):
        raise ValueError(f"max_calls must be between {WEATHER_MIN_CALLS} and "
                         f"{wx.MAX_CALLS_LIMIT}")
    opts = wx.WeatherBackfillOptions(first=first, last=last, air=flags["air"], redo=flags["redo"],
                                     max_calls=float(cap))
    return opts, {"first": first.isoformat(), "last": last.isoformat(), "air": flags["air"],
                  "redo": flags["redo"], "max_calls": cap}


class TooSoon(Exception):
    """Run now was asked for the same job less than RUN_NOW_EVERY_S ago."""

    def __init__(self, title: str, seconds: int):
        super().__init__(f"{title} was asked to run less than a minute ago; "
                         f"try again in {seconds} s")
        self.seconds = seconds


def _iso(t: datetime | None) -> str | None:
    return t.astimezone(timezone.utc).isoformat(timespec="seconds") if t else None


def shown_path(path: Path) -> str:
    """A file's path as the page shows it: from the project root, never the whole disk path
    (that would name the account and the folders above the project)."""
    try:
        return Path(path).resolve().relative_to(ROOT.resolve()).as_posix()
    except ValueError:
        return Path(path).name


def _shown_value(v: Any) -> Any:
    if isinstance(v, Path):
        return shown_path(v)
    if isinstance(v, tuple):
        return list(v)
    return v


def _git(*args: str) -> subprocess.CompletedProcess | None:
    """git in the project, with fixed arguments only (nothing from a request reaches it)."""
    try:
        return subprocess.run(["git", *args], cwd=ROOT, capture_output=True, text=True,
                              timeout=3)
    except (OSError, subprocess.SubprocessError):
        return None


def running_commit() -> str | None:
    """The commit this server runs: CHATBOT_COMMIT when a build has no .git, else git's HEAD."""
    sha = (os.environ.get("CHATBOT_COMMIT") or "").strip()
    if not sha:
        out = _git("rev-parse", "HEAD")
        sha = out.stdout.strip() if out and out.returncode == 0 else ""
    return sha if re.fullmatch(r"[0-9a-f]{7,40}", sha) else None


def code_location(cls: type) -> dict:
    """Where a job's code is: its file from the project root, the line its class starts on, and
    a GitHub link pinned to the running commit. Says when that commit isn't on GitHub yet, or
    when the file has changed since it, because the link would then show other lines."""
    path = shown_path(Path(inspect.getsourcefile(cls) or ""))
    line = inspect.getsourcelines(cls)[1]
    commit = running_commit()
    on_github = changed = None
    if commit:
        out = _git("branch", "-r", "--contains", commit)
        on_github = bool(out and out.returncode == 0 and out.stdout.strip())
        out = _git("diff", "--quiet", commit, "--", path)
        changed = bool(out and out.returncode == 1)
    return {"path": path, "line": line, "commit": commit[:12] if commit else None,
            "on_github": on_github, "changed_since_commit": changed,
            "url": f"{REPO_URL}/blob/{commit or 'main'}/{path}#L{line}"}


def _source(source_id: str) -> dict:
    s = SOURCE_BY_ID.get(source_id)
    if s is None:
        return {"id": source_id, "name": source_id}
    return {"id": s.id, "name": s.name, "short": s.short, "publisher": s.publisher,
            "gives": s.gives, "url": s.url, "licence": s.licence, "licence_url": s.licence_url}


class Collectors:
    def __init__(self, memory: Memory, *, collect_default: bool, record_default: bool = True,
                 tick_s: float = 30.0, base: Config | None = None, client: Client | None = None):
        self.memory = memory
        # Defaults plus collector.toml, on the chatbot's database; the page's changes go on top.
        self.base = base or replace(load_config(), db_path=memory.path, log_file=None)
        self.path = controls.controls_path(self.base)
        self.collect_default = collect_default
        self.record_default = record_default
        self.tick_s = tick_s
        self.replay = CollectorReplay()
        self._client = client
        # Called when a weather backfill ends, so the twin's readers see the new hours at once.
        self.on_weather_change: Callable[[], None] | None = None
        self.weather_pace_s = wx.PACE_S_PER_CALL  # the pause per Open-Meteo call (tests: none)
        self._cv = threading.Condition()
        self._queue: list[str] = []  # jobs asked for with Run now, in order
        self._hold_until = 0.0  # monotonic time before which the queue waits
        self._pass_now = True
        self._passing = False
        self._last_pass_end: datetime | None = None
        self._asked_at: dict[str, float] = {}  # monotonic time of each job's last Run now
        self.current: str | None = None  # the job running in this process right now
        self.current_since: datetime | None = None
        self.last_pass: dict = {}
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None
        self._bf_lock = threading.Lock()
        self._bf_thread: threading.Thread | None = None
        self._bf_stop: threading.Event | None = None
        self._bf_state: dict[str, Any] | None = None
        self._wx_lock = threading.Lock()
        self._wx_thread: threading.Thread | None = None
        self._wx_stop: threading.Event | None = None
        self._wx_state: dict[str, Any] | None = None

    # -- state -------------------------------------------------------------------------------

    def controls(self) -> controls.Controls:
        return controls.load(self.path)

    def collecting(self, page: controls.Controls | None = None) -> bool:
        page = page or self.controls()
        return self.collect_default if page.collecting is None else page.collecting

    def recording(self, page: controls.Controls | None = None) -> bool:
        if self.memory.recorder is None:
            return False
        page = page or self.controls()
        return self.record_default if page.recording is None else page.recording

    def config(self, page: controls.Controls | None = None) -> Config:
        return controls.apply(self.base, page or self.controls())

    # -- the thread --------------------------------------------------------------------------

    def start(self) -> None:
        page = self.controls()
        if self.memory.recorder is not None:
            self.memory.recorder.paused = not self.recording(page)
        self.memory.collecting = self.collecting(page)
        if self.memory.collecting:
            per_day = sum(b.requests_per_day for b in scheduler.estimate_budget(self.config(page))
                          if b.nokia)
            log.info("full collection on: about %d city API requests a day (budget %d)",
                     per_day, self.base.daily_request_budget)
        if self._thread is None:
            self._thread = threading.Thread(target=self._run, name="twin-collector", daemon=True)
            self._thread.start()

    def stop(self, timeout: float = 20.0) -> None:
        self._stop.set()
        with self._bf_lock:
            bf_stop = self._bf_stop
            bf_thread = self._bf_thread
        if bf_stop is not None:
            bf_stop.set()
        with self._wx_lock:
            wx_stop, wx_thread = self._wx_stop, self._wx_thread
        if wx_stop is not None:
            wx_stop.set()
        with self._cv:
            self._cv.notify_all()
        if self._thread is not None:
            self._thread.join(timeout)
        if bf_thread is not None:
            bf_thread.join(min(timeout, 15.0))
        if wx_thread is not None:
            wx_thread.join(min(timeout, 15.0))

    def _run(self) -> None:
        next_pass = time.monotonic()
        while not self._stop.is_set():
            with self._cv:
                while not self._stop.is_set() and not self._pass_now:
                    t = time.monotonic()
                    if t >= next_pass or (self._queue and t >= self._hold_until):
                        break
                    wake = min(next_pass, self._hold_until) if self._queue else next_pass
                    self._cv.wait(timeout=max(0.05, wake - t))
                due = self._pass_now or time.monotonic() >= next_pass
                self._pass_now = False
            if self._stop.is_set():
                break
            try:
                self.turn(due)
            except Exception:  # noqa: BLE001 - the thread must outlive any one pass
                log.exception("collector pass failed")
            if due:
                next_pass = time.monotonic() + self.tick_s

    def turn(self, due: bool) -> None:
        """One turn of the thread: the jobs asked for by name, then a scheduled pass if one is
        due and collection is on. Public so tests can drive it without the thread."""
        with self._cv:
            asked = self._queue if time.monotonic() >= self._hold_until else []
            self._queue = [j for j in self._queue if j not in asked]
        page = self.controls()
        self.memory.collecting = self.collecting(page)
        if self.memory.recorder is not None:
            self.memory.recorder.paused = not self.recording(page)
        if asked:
            self._pass(only=asked, force=True)
        if due and self.memory.collecting:
            self._pass()

    def _pass(self, *, only: list[str] | None = None, force: bool = False) -> None:
        started = db.utcnow()
        if scheduler.lock_held_elsewhere(self.base):
            self.last_pass = {"at": _iso(started), "outcome": "elsewhere"}
            if only:  # the other collector is mid-pass: try these again in a few seconds
                with self._cv:
                    self._queue = [j for j in only if j not in self._queue] + self._queue
                    self._hold_until = time.monotonic() + RETRY_S
            return
        self._passing = True
        try:
            summaries = scheduler.run_pass(self.base, only=only, force=force, client=self.client(),
                                           on_job=self._on_job)
            failed = [s.job for s in summaries if s.status == "error"]
            self.last_pass = {
                "at": _iso(started), "outcome": "ran" if summaries else "nothing due",
                "jobs": [s.job for s in summaries], "failed": failed}
        except Exception as e:  # noqa: BLE001
            log.exception("collector pass failed")
            self.last_pass = {"at": _iso(started), "outcome": "error",
                              "message": f"{type(e).__name__}: {e}"}
        finally:
            self._passing = False
            # Runs that started before this are this server's own (the run lock keeps any
            # other collector out while a pass is on); a newer one is another collector's.
            self._last_pass_end = db.utcnow()

    def client(self) -> Client:
        if self._client is None:
            self._client = Client(self.base)
        return self._client

    def _on_job(self, name: str | None) -> None:
        with self._cv:
            self.current = name
            self.current_since = db.utcnow() if name else None

    # -- what the page changes ---------------------------------------------------------------

    def set_collecting(self, on: bool) -> None:
        controls.update(self.path, lambda c: setattr(c, "collecting", on))
        self.memory.collecting = on
        with self._cv:
            self._pass_now = on
            self._cv.notify_all()

    def set_recording(self, on: bool) -> None:
        if self.memory.recorder is None:
            raise ValueError("this server doesn't record what pages fetch (CHATBOT_RECORD=0)")
        controls.update(self.path, lambda c: setattr(c, "recording", on))
        self.memory.recorder.paused = not on

    def update_job(self, name: str, patch: dict) -> None:
        """Change a job's switch, cadence or night window. A value equal to the default is
        dropped, so the page shows only real changes."""
        self._known(name)
        patch = controls.clean_job_patch(patch)
        base = self.base.jobs[name]

        def change(c: controls.Controls) -> None:
            merged = {**c.jobs.get(name, {}), **patch}
            merged = {k: v for k, v in merged.items() if getattr(base, k) != v}
            if merged:
                c.jobs[name] = merged
            else:
                c.jobs.pop(name, None)

        controls.update(self.path, change)
        with self._cv:
            self._cv.notify_all()

    def reset_job(self, name: str) -> None:
        self._known(name)
        controls.update(self.path, lambda c: c.jobs.pop(name, None))

    def run_now(self, name: str) -> str:
        """Queue a job to run at once, whether or not it is due or switched on. Once a minute
        per job at most: Run now must not be a way to hammer the city's API."""
        self._known(name)
        with self._cv:
            if name == self.current:
                return "running"
            if name in self._queue:
                return "queued"
            waited = time.monotonic() - self._asked_at.get(name, float("-inf"))
            if waited < RUN_NOW_EVERY_S:
                raise TooSoon(JOB_INFO[name].title if name in JOB_INFO else name,
                              int(RUN_NOW_EVERY_S - waited) + 1)
            self._asked_at[name] = time.monotonic()
            self._queue.append(name)
            self._cv.notify_all()
        return "queued"

    def _known(self, name: str) -> None:
        if name not in JOBS or name not in self.base.jobs:
            raise UnknownJob(name)

    # -- history backfill --------------------------------------------------------------------

    def start_backfill(self, body: dict[str, Any]) -> dict[str, Any]:
        """Start a gentle history backfill on a background thread under the backfill file lock."""
        now = db.utcnow()
        cfg = self.config()
        opts, summary = parse_backfill_options(body, now, cfg.timezone)
        with self._bf_lock:
            if self._bf_thread is not None and self._bf_thread.is_alive():
                raise BackfillBusy("A backfill is already running.")
            lock = scheduler.FileLock(scheduler.lock_path(self.base, "backfill"))
            if not lock.acquire():
                raise BackfillBusy("Another backfill is already running on this database.")
            stop = threading.Event()
            self._bf_stop = stop
            state: dict[str, Any] = {
                "status": "running",
                "started_at": _iso(now),
                "finished_at": None,
                "options": summary,
                "step": opts.what[0],
                "requests": 0,
                "max_requests": opts.max_requests,
                "rows": {},
                "devices_done": 0,
                "devices_pending": 0,
                "stopped_by_budget": False,
                "errors": [],
                "recent_log": [],
            }
            self._bf_state = state

            def on_progress(p: dict[str, Any]) -> None:
                with self._bf_lock:
                    state["step"] = p.get("step")
                    state["requests"] = p.get("requests", state["requests"])
                    state["rows"] = p.get("rows", state["rows"])
                    state["devices_done"] = p.get("devices_done", state["devices_done"])
                    state["devices_pending"] = p.get("devices_pending", state["devices_pending"])
                    msg = (p.get("message") or "").strip()
                    if msg and (not state["recent_log"] or state["recent_log"][-1] != msg):
                        state["recent_log"] = [*state["recent_log"][-5:], msg]

            def worker() -> None:
                try:
                    report = run_backfill(
                        cfg, opts, client=self._client, stop=stop, on_progress=on_progress,
                        log_fn=lambda m: log.info("backfill: %s", m),
                    )
                    with self._bf_lock:
                        state["finished_at"] = _iso(db.utcnow())
                        state["requests"] = report.requests
                        state["rows"] = dict(report.rows)
                        state["devices_done"] = report.devices_done
                        state["devices_pending"] = report.devices_pending
                        state["stopped_by_budget"] = report.stopped_by_budget
                        state["errors"] = list(report.errors[:8])
                        if report.stopped:
                            state["status"] = "stopped"
                        elif report.errors and not sum(report.rows.values()):
                            state["status"] = "error"
                        else:
                            state["status"] = "done"
                except Exception as e:  # noqa: BLE001
                    log.exception("backfill failed")
                    with self._bf_lock:
                        state["finished_at"] = _iso(db.utcnow())
                        state["status"] = "error"
                        state["errors"] = [f"{type(e).__name__}: {e}"]
                finally:
                    lock.release()

            t = threading.Thread(target=worker, name="twin-backfill", daemon=True)
            self._bf_thread = t
            t.start()
            return dict(state)

    def stop_backfill(self) -> bool:
        """Ask the running backfill thread to stop and save its progress."""
        with self._bf_lock:
            if self._bf_thread is not None and self._bf_thread.is_alive() and self._bf_stop:
                self._bf_stop.set()
                if self._bf_state is not None and self._bf_state["status"] == "running":
                    self._bf_state["status"] = "stopping"
                return True
        return False

    def _backfill_report(
        self, last_run: dict[str, Any] | None, progress: dict[str, Any]
    ) -> dict[str, Any]:
        with self._bf_lock:
            alive = self._bf_thread is not None and self._bf_thread.is_alive()
            state = dict(self._bf_state) if self._bf_state is not None else {
                "status": "idle",
                "started_at": None,
                "finished_at": None,
                "options": None,
                "step": None,
                "requests": 0,
                "max_requests": 0,
                "rows": {},
                "devices_done": 0,
                "devices_pending": 0,
                "stopped_by_budget": False,
                "errors": [],
                "recent_log": [],
            }
            if state.get("rows") is not None:
                state["rows"] = dict(state["rows"])
            if state.get("errors") is not None:
                state["errors"] = list(state["errors"])
            if state.get("recent_log") is not None:
                state["recent_log"] = list(state["recent_log"])
        elsewhere = False
        if not alive:
            lock = scheduler.FileLock(scheduler.lock_path(self.base, "backfill"))
            if not lock.acquire():
                elsewhere = True
            else:
                lock.release()
        return {
            **state,
            "elsewhere_now": elsewhere,
            "last_run": last_run,
            "progress": progress,
            "defaults": {
                "since_days": 30,
                "what": ["traffic", "speed", "events"],
                "types": list(DEFAULT_TYPES),
                "max_requests": BACKFILL_DEFAULT_REQUESTS,
                "min_requests": BACKFILL_MIN_REQUESTS,
                "max_requests_limit": BACKFILL_MAX_REQUESTS,
                "concurrency": 1,
            },
        }

    # -- weather backfill --------------------------------------------------------------------

    def weather_estimate(self, body: dict[str, Any]) -> dict[str, Any]:
        """What a weather backfill of these days would fetch and spend, against what the memory
        already holds."""
        opts, _ = parse_weather_backfill({**body, "max_calls": wx.DEFAULT_MAX_CALLS},
                                         db.utcnow().astimezone(timezone.utc).date())
        held: dict = {}
        unknown = False
        if not opts.redo:
            try:
                with self.memory.reading(timeout=2.0) as con:
                    held = wx.held_by_day(con)
            except FileNotFoundError:
                held = {}
            except (Unavailable, duckdb.Error):
                held, unknown = {}, True
        months = held_months = 0
        calls = 0.0
        for c in wx.plan(opts.first, opts.last):
            weather_done, air_done = wx.chunk_held(c, held)
            air_done = air_done or not (opts.air and c.air)
            if weather_done and air_done:
                held_months += 1
                continue
            months += 1
            calls += (0 if weather_done else wx.call_weight(c.days, len(wx.HOURLY))) + (
                0 if air_done else wx.call_weight(c.days, len(wx.AIR_HOURLY)))
        return {"months": months, "months_held": held_months, "held_unknown": unknown,
                "calls": round(calls, 1),
                "minutes": math.ceil(calls * wx.PACE_S_PER_CALL / 60),
                "free_calls_per_day": wx.FREE_CALLS_PER_DAY}

    def start_weather_backfill(self, body: dict[str, Any]) -> dict[str, Any]:
        """Start a weather backfill on a background thread, under its own file lock (a
        `collector weather-backfill` elsewhere holds the same one)."""
        now = db.utcnow()
        opts, summary = parse_weather_backfill(body, now.astimezone(timezone.utc).date())
        opts.pace_s_per_call = self.weather_pace_s
        cfg = self.config()
        with self._wx_lock:
            if self._wx_thread is not None and self._wx_thread.is_alive():
                raise BackfillBusy("A weather backfill is already running.")
            lock = scheduler.FileLock(scheduler.lock_path(self.base, "weather-backfill"))
            if not lock.acquire():
                raise BackfillBusy("Another weather backfill is already running on this "
                                   "database.")
            stop = threading.Event()
            self._wx_stop = stop
            state: dict[str, Any] = {**_WEATHER_IDLE, "status": "running",
                                     "started_at": _iso(now), "options": summary}
            self._wx_state = state

            def on_progress(r: wx.WeatherBackfillReport, message: str) -> None:
                with self._wx_lock:
                    state.update(_weather_progress(r))
                    if message and (not state["recent_log"] or state["recent_log"][-1] != message):
                        state["recent_log"] = [*state["recent_log"][-5:], message]

            def worker() -> None:
                try:
                    report = wx.run_weather_backfill(cfg, opts, client=self._client, stop=stop,
                                                     on_progress=on_progress)
                    with self._wx_lock:
                        state.update(_weather_progress(report))
                        state["finished_at"] = _iso(db.utcnow())
                        if report.stopped:
                            state["status"] = "stopped"
                        elif report.errors and not (report.hours or report.air_hours
                                                    or report.months_held):
                            state["status"] = "error"
                        else:
                            state["status"] = "done"
                except Exception as e:  # noqa: BLE001
                    log.exception("weather backfill failed")
                    with self._wx_lock:
                        state["finished_at"] = _iso(db.utcnow())
                        state["status"] = "error"
                        state["errors"] = [f"{type(e).__name__}: {e}"]
                finally:
                    lock.release()
                    if self.on_weather_change is not None:
                        self.on_weather_change()

            t = threading.Thread(target=worker, name="twin-weather-backfill", daemon=True)
            self._wx_thread = t
            t.start()
            return dict(state)

    def stop_weather_backfill(self) -> bool:
        """Ask a running weather backfill to stop; the months it finished are kept."""
        with self._wx_lock:
            if self._wx_thread is not None and self._wx_thread.is_alive() and self._wx_stop:
                self._wx_stop.set()
                if self._wx_state is not None and self._wx_state["status"] == "running":
                    self._wx_state["status"] = "stopping"
                return True
        return False

    def _weather_report(self, held: dict[str, Any] | None, last_run: dict[str, Any] | None,
                        now: datetime) -> dict[str, Any]:
        with self._wx_lock:
            alive = self._wx_thread is not None and self._wx_thread.is_alive()
            state = dict(self._wx_state or _WEATHER_IDLE)
            state["errors"] = list(state["errors"])
            state["recent_log"] = list(state["recent_log"])
        elsewhere = False
        if not alive:
            lock = scheduler.FileLock(scheduler.lock_path(self.base, "weather-backfill"))
            if lock.acquire():
                lock.release()
            else:
                elsewhere = True
        return {
            # readable False: the memory was busy or missing just now, so the page keeps what it
            # last read rather than saying nothing is held.
            "held": {**(held or wx.summary(None)), "readable": held is not None},
            "backfill": {**state, "elsewhere_now": elsewhere, "last_run": last_run},
            "limits": {
                "earliest": wx.ERA5_FROM.isoformat(), "history_from": wx.HISTORY_FROM.isoformat(),
                "air_from": wx.AIR_FROM.isoformat(),
                "today": now.astimezone(timezone.utc).date().isoformat(),
                "free_calls_per_day": wx.FREE_CALLS_PER_DAY,
                "default_max_calls": wx.DEFAULT_MAX_CALLS, "min_calls": WEATHER_MIN_CALLS,
                "max_calls_limit": wx.MAX_CALLS_LIMIT,
            },
            "sources": wx.SOURCES,
        }

    # -- one job in depth ("How it's collected") ---------------------------------------------

    def how(self, name: str, now: datetime | None = None) -> dict:
        """One job in two layers. The plain words come from collector/catalog.py. Everything
        technical is read now, never written twice: the job class's docstring and place in the
        code, what it declares (calls, tables, settings), the settings in force, and the tables
        and runs in the database. Only the listed settings are shown, never the environment,
        and paths are shown from the project root."""
        self._known(name)
        now = now or db.utcnow()
        job, info = JOBS[name], JOB_INFO[name]
        cfg = self.config()
        jc, base = cfg.jobs[name], self.base.jobs[name]

        tables: list[dict] = []
        runs: list[dict] = []
        counts: dict[str, int] = {}
        store_note = None
        try:
            with self.memory.reading(timeout=2.0) as con:
                counts = dict(con.execute(
                    "SELECT type, count(*) FROM devices WHERE in_inventory GROUP BY type"
                ).fetchall())
                known = {r[0] for r in con.execute(
                    "SELECT table_name FROM information_schema.tables").fetchall()}
                for t in job.writes:
                    if t not in known:  # names come from the code, and must exist besides
                        continue
                    cols = con.execute(
                        """SELECT column_name, data_type FROM information_schema.columns
                           WHERE table_name = ? ORDER BY ordinal_position""", [t]).fetchall()
                    entry = {"name": t, "columns": [{"name": c, "type": ty} for c, ty in cols],
                             "rows": con.execute(f'SELECT count(*) FROM "{t}"').fetchone()[0],
                             "oldest": None, "newest": None,
                             "shared_with": [JOB_INFO[o].title for o, oj in JOBS.items()
                                             if o != name and t in oj.writes and o in JOB_INFO]}
                    col = TIME_COLUMNS.get(t)
                    if col:
                        lo, hi = con.execute(
                            f'SELECT min("{col}"), max("{col}") FROM "{t}"').fetchone()
                        entry["oldest"], entry["newest"] = _iso(lo), _iso(hi)
                    tables.append(entry)
                runs = [
                    {"started": _iso(s), "status": st, "seconds": round((f - s).total_seconds(), 1)
                     if f and s else None, "requests": rq, "rows": rw, "message": m or None}
                    for s, f, st, rq, rw, m in con.execute(
                        """SELECT started_at, finished_at, status, requests, rows_written, message
                           FROM job_runs WHERE job = ? ORDER BY started_at DESC LIMIT 10""",
                        [name]).fetchall()]
        except FileNotFoundError:
            store_note = "the twin's memory is empty: nothing has been recorded yet"
        except Unavailable as e:
            store_note = str(e)
        except duckdb.Error as e:
            store_note = f"the twin's memory can't be read: {_first_line(e)}"

        budget = {b.job: b for b in scheduler.estimate_budget(cfg, counts or None, now)}[name]
        settings = [
            {"key": "every_minutes", "label": SETTING_LABELS["every_minutes"],
             "value": jc.every_minutes, "default": base.every_minutes},
            {"key": "enabled", "label": SETTING_LABELS["enabled"], "value": jc.enabled,
             "default": base.enabled},
            {"key": "night_only", "label": SETTING_LABELS["night_only"], "value": jc.night_only,
             "default": base.night_only},
        ] + [{"key": k, "label": SETTING_LABELS[k], "value": _shown_value(getattr(cfg, k)),
              "default": None} for k in (*job.settings, *COMMON_SETTINGS)]
        return {
            "name": name,
            "title": info.title,
            "summary": info.summary,
            "how": info.how,
            "records": info.records,
            "uses": info.uses,
            "source": _source(info.source),
            "doc": inspect.getdoc(type(job)) or None,
            "code": code_location(type(job)),
            "calls": [{"endpoint": e, "method": "GET", "url": job.call_url(e, cfg)}
                      for e in job.calls],
            "cost": {"per_run": round(budget.requests_per_run, 1),
                     "per_day": round(budget.requests_per_day),
                     "why": job.cost_note(counts or KNOWN_COUNTS, cfg),
                     "counts_against_budget": job.nokia},
            "settings": settings,
            "tables": tables,
            "runs": runs,
            "store_note": store_note,
        }

    # -- the report --------------------------------------------------------------------------

    def report(self, now: datetime | None = None) -> dict:
        now = now or db.utcnow()
        page = self.controls()
        cfg = self.config(page)
        collecting = self.collecting(page)
        with self._cv:
            current, current_since, queued = self.current, self.current_since, list(self._queue)

        store: dict = {"path": shown_path(self.memory.path), "status": "ok"}
        last: dict = {}
        per_job_24h: dict[str, int] = {}
        counts: dict[str, int] = {}
        errors: list[dict] = []
        newest_run = None
        bf_last: dict[str, Any] | None = None
        bf_progress: dict[str, Any] = {"devices_done": 0, "devices_total": 0, "by_type": []}
        wx_held: dict[str, Any] | None = None
        try:
            store["size_mb"] = round(self.memory.path.stat().st_size / 1e6, 1)
            with self.memory.reading(timeout=2.0) as con:
                day_ago = now - timedelta(hours=24)
                for row in con.execute(
                    """SELECT job, arg_max(status, started_at), max(started_at),
                              arg_max(finished_at, started_at), arg_max(requests, started_at),
                              arg_max(rows_written, started_at), arg_max(message, started_at),
                              max(started_at) FILTER (WHERE status IN ('ok', 'partial')),
                              count(*) FILTER (WHERE status = 'error' AND started_at > ?),
                              sum(requests) FILTER (WHERE started_at > ?)
                       FROM job_runs GROUP BY job""", [day_ago, day_ago]).fetchall():
                    name, status, started, finished, requests, rows, message, last_ok, err, req = row
                    last[name] = {
                        "status": status, "started": _iso(started),
                        "seconds": round((finished - started).total_seconds(), 1)
                        if finished and started else None,
                        "requests": requests, "rows": rows, "message": message or None,
                        "last_ok": _iso(last_ok), "errors_24h": err or 0,
                        "_last_ok": last_ok, "_started": started,
                    }
                    per_job_24h[name] = int(req or 0)
                    if name not in ("backfill", "weather_backfill"):  # this server's own
                        newest_run = max(filter(None, (newest_run, started)), default=None)
                counts = dict(con.execute(
                    "SELECT type, count(*) FROM devices WHERE in_inventory GROUP BY type"
                ).fetchall())
                if "backfill" in last:
                    b = last["backfill"]
                    bf_last = {k: b[k] for k in (
                        "status", "started", "seconds", "requests", "rows", "message"
                    )}
                wx_held = wx.summary(con)
                try:
                    prog_rows = con.execute(
                        """SELECT d.type, count(DISTINCT bp.device) FILTER (WHERE bp.done),
                                  min(bp.oldest_ms)
                           FROM backfill_progress bp JOIN devices d ON d.name = bp.device
                           GROUP BY d.type"""
                    ).fetchall()
                except duckdb.CatalogException:
                    prog_rows = []
                prog_by_type = {t: (int(done or 0), old) for t, done, old in prog_rows}
                by_type = []
                for dt in DEFAULT_TYPES:
                    total = counts.get(dt, 0)
                    done, old_ms = prog_by_type.get(dt, (0, None))
                    oldest = (
                        _iso(datetime.fromtimestamp(old_ms / 1000, tz=timezone.utc))
                        if old_ms is not None else None
                    )
                    by_type.append({
                        "type": dt,
                        "label": TYPE_LABELS.get(dt, dt),
                        "done": done,
                        "total": total,
                        "oldest": oldest,
                    })
                bf_progress = {
                    "devices_done": sum(x["done"] for x in by_type),
                    "devices_total": sum(x["total"] for x in by_type),
                    "by_type": by_type,
                }
                errors = [
                    {"at": _iso(ts), "job": job, "kind": kind, "message": msg,
                     "title": JOB_INFO[job].title if job in JOB_INFO else job}
                    for ts, job, kind, msg in con.execute(
                        """SELECT ts, job, kind, message FROM api_errors
                           ORDER BY ts DESC LIMIT 8""").fetchall()
                ]
        except FileNotFoundError:
            store["status"] = "missing"
            store["message"] = "the twin's memory is empty: nothing has been recorded yet"
        except Unavailable as e:
            store["status"] = e.reason
            store["message"] = str(e)
        except duckdb.Error as e:
            store["status"] = "error"
            store["message"] = f"the twin's memory can't be read: {_first_line(e)}"

        budget_lines = {b.job: b for b in scheduler.estimate_budget(cfg, counts or None, now)}
        night = sun.is_night(now, cfg.latitude, cfg.longitude)
        jobs = []
        for name, jc in cfg.jobs.items():
            info = JOB_INFO.get(name)
            if info is None or name not in JOBS:
                continue
            base = self.base.jobs[name]
            b = budget_lines[name]
            mine = last.get(name)
            next_due = None
            if jc.enabled and mine and mine["_last_ok"]:
                next_due = _iso(max(now, mine["_last_ok"] + timedelta(minutes=jc.every_minutes)))
            elif jc.enabled:
                next_due = _iso(now)
            state = ("running" if name == current else "queued" if name in queued else None)
            jobs.append({
                "name": name, **info.public(), "source": _source(info.source),
                "tables": list(JOBS[name].writes),
                "enabled": jc.enabled, "every_minutes": jc.every_minutes,
                "night_only": jc.night_only,
                "defaults": {"enabled": base.enabled, "every_minutes": base.every_minutes,
                             "night_only": base.night_only},
                "changed": sorted(page.jobs.get(name, {})),
                "counts_against_budget": JOBS[name].nokia,
                "requests_per_run": round(b.requests_per_run, 2),
                "requests_per_day": round(b.requests_per_day),
                "requests_24h": per_job_24h.get(name, 0),
                "waiting_for_dark": jc.enabled and jc.night_only and not night,
                "state": state,
                "running_since": _iso(current_since) if state == "running" else None,
                "last": {k: v for k, v in mine.items() if not k.startswith("_")} if mine else None,
                "next_due": next_due,
            })
        order = {g: i for i, g in enumerate(GROUPS)}
        jobs.sort(key=lambda j: order.get(j["group"], len(order)))

        nokia_per_day = sum(b.requests_per_day for b in budget_lines.values() if b.nokia)
        other_per_day = sum(b.requests_per_day for b in budget_lines.values() if not b.nokia)
        nokia_24h = sum(v for k, v in per_job_24h.items() if JOBS.get(k) is None or JOBS[k].nokia)
        elsewhere_now = not self._passing and scheduler.lock_held_elsewhere(self.base)
        mine_until = self._last_pass_end
        other = newest_run if newest_run and (mine_until is None or newest_run > mine_until) else None
        recorder = {"on": False}
        if self.memory.recorder is not None:
            recorder = self.memory.recorder.status()
            recorder["last_flush"] = _iso(self.memory.recorder.last_flush)  # with its offset
        recorder["recording"] = self.recording(page)
        return {
            "now": _iso(now),
            "collecting": collecting,
            "decided_on_page": page.collecting is not None,
            "collect_default": self.collect_default,
            "elsewhere_now": elsewhere_now,
            # The newest run this server didn't make: Task Scheduler, Docker, another server.
            "other_collector_last_run": _iso(other),
            "other_collector_recent": bool(other and now - other < RECENT),
            "last_pass_here": self.last_pass or None,
            "running": current,
            "queued": queued,
            "night": night,
            "night_fraction": round(sun.night_fraction(now, cfg.latitude, cfg.longitude), 3),
            "store": store,
            "budget": {
                "per_day": round(nokia_per_day), "limit": cfg.daily_request_budget,
                "last_24h": nokia_24h, "other_per_day": round(other_per_day),
            },
            "recorder": recorder,
            "jobs": jobs,
            "groups": list(GROUPS),
            "unrecorded": [{"source": _source(sid), "why": why} for sid, why in UNRECORDED.items()],
            "recent_errors": errors,
            "cadences": list(controls.CADENCES),
            "changed_at": page.changed_at,
            "backfill": self._backfill_report(bf_last, bf_progress),
            "weather": self._weather_report(
                wx_held, {k: last["weather_backfill"][k] for k in (
                    "status", "started", "seconds", "requests", "rows", "message")}
                if "weather_backfill" in last else None, now),
        }


_WEATHER_IDLE: dict[str, Any] = {
    "status": "idle", "started_at": None, "finished_at": None, "options": None,
    "months_total": 0, "months_done": 0, "months_held": 0, "hours": 0, "air_hours": 0,
    "calls": 0.0, "requests": 0, "reached": None, "month": None, "errors": [], "recent_log": [],
    "stopped_by_cap": False, "stopped_by_limit": False,
}


def _weather_progress(r: wx.WeatherBackfillReport) -> dict[str, Any]:
    return {"months_total": r.months_total, "months_done": r.months_done,
            "months_held": r.months_held, "hours": r.hours, "air_hours": r.air_hours,
            "calls": round(r.calls, 1), "requests": r.requests,
            "reached": r.reached.isoformat() if r.reached else None, "month": r.month,
            "errors": list(r.errors[:8]), "stopped_by_cap": r.stopped_by_cap,
            "stopped_by_limit": r.stopped_by_limit}


def _first_line(e: Exception) -> str:
    return str(e).strip().splitlines()[0] if str(e).strip() else type(e).__name__
