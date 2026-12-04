"""Where the fields are kept: one cube per dataset and run, on disk, the last two runs kept.

    data/chatbot_cache/forecast_grids/<dataset>/
        state.json                      the last poll of the bucket, the last failure
        height_<domain>.npy             the model's ground on the lattice (it doesn't change)
        <run>/manifest.json             run, available at, valid times, box, grid, credit
        <run>/cube.npz                  every variable on the lattice, float32, with coverage
        <run>/strips/<domain>/<var>/<day>.png   made when first asked for, then kept

A run's folder is written under a temporary name and renamed when complete, so a reader never
sees half a run, and the collector (another process) and the server can share the folder. A
lock file in the dataset's folder lets only one of them fetch a dataset at a time.
"""

from __future__ import annotations

import json
import logging
import os
import shutil
import threading
import time
from collections import OrderedDict
from pathlib import Path

import numpy as np

from chatbot.fields.read import Cube, iso
from chatbot.settings import CACHE_DIR

log = logging.getLogger(__name__)

ROOT = CACHE_DIR / "forecast_grids"
KEEP_RUNS = 2
LOCK_STALE_S = 20 * 60  # a fetch that held its lock this long has died


def root() -> Path:
    return ROOT


def dataset_dir(dataset: str, base: Path | None = None) -> Path:
    return (base or root()) / dataset


def runs(dataset: str, base: Path | None = None) -> list[str]:
    """The complete runs kept for a dataset, newest first."""
    d = dataset_dir(dataset, base)
    if not d.is_dir():
        return []
    out = [p.name for p in d.iterdir()
           if p.is_dir() and p.name.isdigit() and (p / "manifest.json").is_file()
           and (p / "cube.npz").is_file()]
    return sorted(out, reverse=True)


def manifest(dataset: str, run: str, base: Path | None = None) -> dict | None:
    try:
        return json.loads((dataset_dir(dataset, base) / run / "manifest.json").read_text("utf-8"))
    except (OSError, ValueError):
        return None


def write(cube: Cube, meta: dict, base: Path | None = None) -> Path:
    """Write a run's cube and manifest, then keep only the newest KEEP_RUNS runs."""
    d = dataset_dir(cube.dataset, base)
    d.mkdir(parents=True, exist_ok=True)
    final = d / cube.run.id
    tmp = d / f".{cube.run.id}.{os.getpid()}.{threading.get_ident()}.tmp"
    shutil.rmtree(tmp, ignore_errors=True)
    tmp.mkdir()
    arrays = {k: v.astype(np.float32) for k, v in cube.fields.items()}
    arrays.update({f"{k}__cov": v for k, v in cube.coverage.items()})
    arrays["frames"] = cube.frames.astype(np.int64)
    if cube.height is not None:
        arrays["height"] = cube.height.astype(np.float32)
    np.savez_compressed(tmp / "cube.npz", **arrays)
    (tmp / "manifest.json").write_text(json.dumps(meta, indent=1) + "\n", encoding="utf-8")
    if final.exists():
        old = d / f".{cube.run.id}.old.{os.getpid()}"
        final.rename(old)
        shutil.rmtree(old, ignore_errors=True)
    tmp.rename(final)
    prune(cube.dataset, base)
    return final


def prune(dataset: str, base: Path | None = None, keep: int = KEEP_RUNS) -> None:
    for run in runs(dataset, base)[keep:]:
        shutil.rmtree(dataset_dir(dataset, base) / run, ignore_errors=True)
    d = dataset_dir(dataset, base)
    for p in d.glob(".*.tmp") if d.is_dir() else ():
        if time.time() - p.stat().st_mtime > LOCK_STALE_S:
            shutil.rmtree(p, ignore_errors=True)


def read_state(dataset: str, base: Path | None = None) -> dict:
    try:
        return json.loads((dataset_dir(dataset, base) / "state.json").read_text("utf-8"))
    except (OSError, ValueError):
        return {}


def write_state(dataset: str, base: Path | None = None, **changes) -> dict:
    d = dataset_dir(dataset, base)
    d.mkdir(parents=True, exist_ok=True)
    state = {**read_state(dataset, base), **changes}
    tmp = d / f"state.{os.getpid()}.{threading.get_ident()}.tmp"
    tmp.write_text(json.dumps(state, indent=1) + "\n", encoding="utf-8")
    os.replace(tmp, d / "state.json")
    return state


def heights(dataset: str, domain: str, base: Path | None = None) -> np.ndarray | None:
    try:
        return np.load(dataset_dir(dataset, base) / f"height_{domain}.npy")
    except (OSError, ValueError):
        return None


def keep_heights(dataset: str, domain: str, h: np.ndarray, base: Path | None = None) -> None:
    d = dataset_dir(dataset, base)
    d.mkdir(parents=True, exist_ok=True)
    np.save(d / f"height_{domain}.npy", h.astype(np.float32))


def _alive(pid: int) -> bool:
    """Whether a process of this machine is still running (never signals it)."""
    if pid <= 0:
        return False
    if os.name == "nt":
        import ctypes

        k = ctypes.windll.kernel32  # type: ignore[attr-defined]
        h = k.OpenProcess(0x1000, False, pid)  # PROCESS_QUERY_LIMITED_INFORMATION
        if not h:
            return False
        code = ctypes.c_ulong()
        try:
            return bool(k.GetExitCodeProcess(h, ctypes.byref(code))) and code.value == 259
        finally:
            k.CloseHandle(h)
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


def host() -> str:
    import socket

    return socket.gethostname() or "?"


class Lock:
    """At most one fetch of a dataset at a time, across processes: a file created exclusively,
    holding its process id and host, taken over when that process has exited, or has been
    silent for LOCK_STALE_S. A lock from another host (another container sharing the cache)
    can't be checked for its process, so only its age frees it."""

    def __init__(self, dataset: str, base: Path | None = None):
        self.path = dataset_dir(dataset, base) / ".fetching"
        self.held = False

    def acquire(self) -> bool:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        for _ in range(2):
            try:
                fd = os.open(self.path, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
            except FileExistsError:
                if self.busy():
                    return False
                try:
                    self.path.unlink()
                except FileNotFoundError:
                    pass
                continue
            with os.fdopen(fd, "w") as f:
                f.write(f"{os.getpid()} {host()} {iso(time.time())}\n")
            self.held = True
            return True
        return False

    def busy(self) -> bool:
        try:
            age = time.time() - self.path.stat().st_mtime
            words = self.path.read_text("utf-8").split()
            pid = int(words[0]) if words else 0
        except (FileNotFoundError, ValueError):
            return False
        except OSError:
            return True
        if age >= LOCK_STALE_S:
            return False
        other = len(words) > 2 and words[1] != host()  # "pid host time"; older locks "pid time"
        if other:
            return True  # another host's process: trust the lock until it is stale
        return pid == os.getpid() or _alive(pid)

    def release(self) -> None:
        if self.held:
            try:
                self.path.unlink()
            except FileNotFoundError:
                pass
            self.held = False


class Arrays:
    """The cubes' arrays as they are read from disk, the most recently used kept in memory."""

    def __init__(self, capacity_mb: float = 256):
        self.capacity = int(capacity_mb * 1024 * 1024)
        self._lock = threading.Lock()
        self._items: OrderedDict[tuple, np.ndarray] = OrderedDict()
        self._size = 0

    def get(self, path: Path, key: str) -> np.ndarray | None:
        try:
            stamp = path.stat().st_mtime_ns  # a run read again under the same name is new
        except OSError:
            return None
        k = (str(path), stamp, key)
        with self._lock:
            hit = self._items.get(k)
            if hit is not None:
                self._items.move_to_end(k)
                return hit
        try:
            with np.load(path) as z:
                if key not in z.files:
                    return None
                a = z[key]
        except (OSError, ValueError):
            return None
        with self._lock:
            self._items[k] = a
            self._size += a.nbytes
            while self._size > self.capacity and len(self._items) > 1:
                _, old = self._items.popitem(last=False)
                self._size -= old.nbytes
        return a

    def forget(self, path: Path) -> None:
        with self._lock:
            for k in [k for k in self._items if k[0] == str(path)]:
                self._size -= self._items.pop(k).nbytes
