"""Lightweight JSON-RPC 2.0 MCP client (Streamable HTTP + optional local stdio).

Supports:
- Streamable HTTP endpoints returning either `application/json` or `text/event-stream` (SSE)
- Lazy `initialize` + `notifications/initialized` handshake with `Mcp-Session-Id` tracking
- Automatic single retry with fresh initialization when a session expires (HTTP 400/404)
- Optional local stdio MCP server via `subprocess.Popen`
- Read-only health tracking for `/api/sources`
"""

from __future__ import annotations

import itertools
import json
import logging
import socket
import subprocess
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any

from chatbot.web import Throttle

log = logging.getLogger(__name__)
PROTOCOL_VERSION = "2025-03-26"


class McpError(Exception):
    """An MCP transport or JSON-RPC protocol failure."""


def _parse_mcp_body(raw: str, content_type: str, host: str) -> dict[str, Any]:
    text = raw.strip()
    if not text:
        raise McpError(f"{host} returned an empty MCP response")
    if "text/event-stream" in content_type.lower() or text.startswith("event:") or text.startswith("data:"):
        messages: list[dict[str, Any]] = []
        data_lines: list[str] = []
        for line in text.splitlines():
            if line.startswith("data:"):
                data_lines.append(line[5:].lstrip())
            elif not line.strip() and data_lines:
                payload = "\n".join(data_lines).strip()
                data_lines.clear()
                if payload and payload != "[DONE]":
                    try:
                        parsed = json.loads(payload)
                        if isinstance(parsed, dict):
                            messages.append(parsed)
                    except ValueError:
                        pass
        if data_lines:
            payload = "\n".join(data_lines).strip()
            if payload and payload != "[DONE]":
                try:
                    parsed = json.loads(payload)
                    if isinstance(parsed, dict):
                        messages.append(parsed)
                except ValueError:
                    pass
        for msg in reversed(messages):
            if "result" in msg or "error" in msg:
                return msg
        if messages:
            return messages[-1]
        raise McpError(f"{host} returned an SSE stream with no JSON-RPC payload")
    try:
        parsed = json.loads(text)
    except ValueError:
        raise McpError(f"{host} returned invalid JSON: {text[:120]!r}") from None
    if not isinstance(parsed, dict):
        raise McpError(f"{host} returned unexpected JSON type {type(parsed).__name__}")
    return parsed


class HttpMcpClient:
    """Thread-safe Streamable HTTP MCP client using Python stdlib."""

    def __init__(
        self,
        url: str,
        *,
        user_agent: str,
        headers: dict[str, str] | None = None,
        timeout: float = 20.0,
        throttle_s: float = 0.35,
        client_name: str = "inicosia-twin",
        client_version: str = "0.1.0",
    ) -> None:
        self.url = url
        self.user_agent = user_agent
        self.extra_headers = dict(headers or {})
        self.timeout = timeout
        self.client_name = client_name
        self.client_version = client_version
        self._throttle = Throttle(throttle_s)
        self._lock = threading.Lock()
        self._init_lock = threading.Lock()
        self._ids = itertools.count(1)
        self._session_id: str | None = None
        self._initialized = False
        self._tools: list[dict[str, Any]] | None = None
        self._calls = 0
        self._last_ok_at: float | None = None
        self._last_error: str | None = None
        self._last_tried_at: float | None = None

    @property
    def host(self) -> str:
        return urllib.parse.urlsplit(self.url).netloc or self.url

    def _next_id(self) -> int:
        with self._lock:
            return next(self._ids)

    def _post(self, payload: dict[str, Any], *, session_id: str | None = None, expect_body: bool = True) -> tuple[dict[str, Any] | None, str | None]:
        self._throttle.wait()
        headers = {
            "Content-Type": "application/json",
            "Accept": "application/json, text/event-stream",
            "User-Agent": self.user_agent,
            **self.extra_headers,
        }
        if session_id:
            headers["Mcp-Session-Id"] = session_id
        data = json.dumps(payload).encode("utf-8")
        req = urllib.request.Request(self.url, data=data, method="POST", headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                new_sid = resp.headers.get("Mcp-Session-Id") or resp.headers.get("mcp-session-id") or session_id
                ct = resp.headers.get("Content-Type") or ""
                raw = resp.read().decode("utf-8", "replace")
                if not expect_body and not raw.strip():
                    return None, new_sid
                return _parse_mcp_body(raw, ct, self.host), new_sid
        except urllib.error.HTTPError as e:
            body = e.read().decode("utf-8", "replace")[:300] if e.fp else ""
            raise McpError(f"{self.host} answered HTTP {e.code}: {body}".strip()) from None
        except (urllib.error.URLError, TimeoutError, socket.timeout, ConnectionError) as e:
            raise McpError(f"{self.host} unreachable: {getattr(e, 'reason', e)}") from None

    def _ensure_initialized(self, force: bool = False) -> str | None:
        with self._init_lock:
            if self._initialized and not force:
                return self._session_id
            self._session_id = None
            init_req = {
                "jsonrpc": "2.0",
                "id": self._next_id(),
                "method": "initialize",
                "params": {
                    "protocolVersion": PROTOCOL_VERSION,
                    "capabilities": {},
                    "clientInfo": {"name": self.client_name, "version": self.client_version},
                },
            }
            resp, sid = self._post(init_req)
            if resp and "error" in resp:
                err = resp["error"]
                raise McpError(f"{self.host} initialize error: {err.get('message', err)}")
            self._session_id = sid
            self._initialized = True
            # Best-effort initialized notification; some stateless servers don't require it.
            try:
                self._post(
                    {"jsonrpc": "2.0", "method": "notifications/initialized"},
                    session_id=sid,
                    expect_body=False,
                )
            except McpError as e:
                log.debug("MCP notifications/initialized ignored for %s: %s", self.host, e)
            return self._session_id

    def _rpc(self, method: str, params: dict[str, Any] | None = None) -> dict[str, Any]:
        self._last_tried_at = time.time()
        for attempt in range(2):
            sid = self._ensure_initialized(force=(attempt == 1))
            req = {"jsonrpc": "2.0", "id": self._next_id(), "method": method, "params": params or {}}
            try:
                resp, new_sid = self._post(req, session_id=sid)
                if new_sid:
                    with self._init_lock:
                        self._session_id = new_sid
                if resp is None:
                    raise McpError(f"{self.host} returned empty body for {method}")
                if "error" in resp:
                    err = resp["error"]
                    msg = err.get("message", str(err)) if isinstance(err, dict) else str(err)
                    raise McpError(f"{self.host} {method} failed: {msg}")
                self._calls += 1
                self._last_ok_at = time.time()
                self._last_error = None
                return resp.get("result") or {}
            except McpError as e:
                msg = str(e)
                if attempt == 0 and any(code in msg for code in ("HTTP 400", "HTTP 404", "session", "Session")):
                    with self._init_lock:
                        self._initialized = False
                        self._session_id = None
                    continue
                self._last_error = msg
                raise
        raise McpError(f"{self.host} {method} failed after retry")

    def list_tools(self, *, refresh: bool = False) -> list[dict[str, Any]]:
        if self._tools is not None and not refresh:
            return list(self._tools)
        result = self._rpc("tools/list", {})
        tools = list(result.get("tools") or [])
        self._tools = tools
        return list(tools)

    def call_tool(self, name: str, arguments: dict[str, Any]) -> dict[str, Any]:
        result = self._rpc("tools/call", {"name": name, "arguments": arguments})
        if result.get("isError"):
            texts = [c.get("text", "") for c in result.get("content", []) if isinstance(c, dict) and c.get("type") == "text"]
            detail = " ".join(texts).strip() or "MCP tool returned an error"
            self._last_error = detail[:300]
            raise McpError(f"{self.host} {name}: {detail[:300]}")
        return result

    def health(self) -> dict[str, Any]:
        if self._last_tried_at is None:
            return {"state": "waiting", "as_of": None, "note": "queried when accommodation is asked about"}
        if self._last_error and self._last_ok_at is None:
            return {"state": "unavailable", "as_of": self._last_tried_at, "note": self._last_error}
        if self._last_error:
            return {"state": "stale", "as_of": self._last_ok_at, "note": f"{self._calls} calls; last failed: {self._last_error}"}
        return {
            "state": "live",
            "as_of": self._last_ok_at,
            "note": f"{self._calls} search call{'s' if self._calls != 1 else ''} ok",
        }

    def close(self) -> None:
        return None


class StdioMcpClient:
    """Optional JSON-RPC 2.0 client over local stdio MCP subprocess."""

    def __init__(self, command: list[str], *, timeout: float = 25.0, client_name: str = "inicosia-twin") -> None:
        self.command = list(command)
        self.timeout = timeout
        self.client_name = client_name
        self._lock = threading.Lock()
        self._ids = itertools.count(1)
        self._proc: subprocess.Popen[str] | None = None
        self._initialized = False
        self._calls = 0
        self._last_ok_at: float | None = None
        self._last_error: str | None = None
        self._last_tried_at: float | None = None

    def _start_locked(self) -> subprocess.Popen[str]:
        if self._proc is not None and self._proc.poll() is None:
            return self._proc
        try:
            self._proc = subprocess.Popen(
                self.command,
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                encoding="utf-8",
                errors="replace",
            )
            self._initialized = False
            return self._proc
        except OSError as e:
            raise McpError(f"couldn't start stdio MCP {' '.join(self.command)}: {e}") from None

    def _send_and_read_locked(self, proc: subprocess.Popen[str], msg: dict[str, Any], expect_reply: bool = True) -> dict[str, Any] | None:
        if proc.stdin is None or proc.stdout is None:
            raise McpError("stdio MCP pipes are unavailable")
        try:
            proc.stdin.write(json.dumps(msg) + "\n")
            proc.stdin.flush()
        except OSError as e:
            raise McpError(f"stdio MCP write failed: {e}") from None
        if not expect_reply:
            return None
        req_id = msg.get("id")
        deadline = time.monotonic() + self.timeout
        while time.monotonic() < deadline:
            line = proc.stdout.readline()
            if not line:
                rc = proc.poll()
                raise McpError(f"stdio MCP exited unexpectedly (code {rc})")
            raw = line.strip()
            if not raw:
                continue
            try:
                parsed = json.loads(raw)
            except ValueError:
                continue
            if isinstance(parsed, dict) and parsed.get("id") == req_id:
                return parsed
        raise McpError(f"stdio MCP timed out after {self.timeout:.0f}s")

    def _ensure_initialized_locked(self) -> subprocess.Popen[str]:
        proc = self._start_locked()
        if not self._initialized:
            init = {
                "jsonrpc": "2.0",
                "id": next(self._ids),
                "method": "initialize",
                "params": {
                    "protocolVersion": PROTOCOL_VERSION,
                    "capabilities": {},
                    "clientInfo": {"name": self.client_name, "version": "0.1.0"},
                },
            }
            resp = self._send_and_read_locked(proc, init)
            if resp and "error" in resp:
                raise McpError(f"stdio MCP initialize failed: {resp['error']}")
            self._send_and_read_locked(proc, {"jsonrpc": "2.0", "method": "notifications/initialized"}, expect_reply=False)
            self._initialized = True
        return proc

    def list_tools(self) -> list[dict[str, Any]]:
        self._last_tried_at = time.time()
        with self._lock:
            proc = self._ensure_initialized_locked()
            resp = self._send_and_read_locked(proc, {"jsonrpc": "2.0", "id": next(self._ids), "method": "tools/list", "params": {}})
        if not resp or "error" in resp:
            err = (resp or {}).get("error", "no response")
            self._last_error = str(err)[:300]
            raise McpError(f"stdio MCP tools/list failed: {err}")
        self._calls += 1
        self._last_ok_at = time.time()
        self._last_error = None
        return list((resp.get("result") or {}).get("tools") or [])

    def call_tool(self, name: str, arguments: dict[str, Any]) -> dict[str, Any]:
        self._last_tried_at = time.time()
        with self._lock:
            proc = self._ensure_initialized_locked()
            resp = self._send_and_read_locked(
                proc,
                {"jsonrpc": "2.0", "id": next(self._ids), "method": "tools/call", "params": {"name": name, "arguments": arguments}},
            )
        if not resp or "error" in resp:
            err = (resp or {}).get("error", "no response")
            self._last_error = str(err)[:300]
            raise McpError(f"stdio MCP {name} failed: {err}")
        result = resp.get("result") or {}
        if result.get("isError"):
            texts = [c.get("text", "") for c in result.get("content", []) if isinstance(c, dict) and c.get("type") == "text"]
            detail = " ".join(texts).strip() or "MCP tool returned an error"
            self._last_error = detail[:300]
            raise McpError(f"stdio MCP {name}: {detail[:300]}")
        self._calls += 1
        self._last_ok_at = time.time()
        self._last_error = None
        return result

    def health(self) -> dict[str, Any]:
        if self._last_tried_at is None:
            return {"state": "waiting", "as_of": None, "note": "optional stdio MCP server"}
        if self._last_error and self._last_ok_at is None:
            return {"state": "unavailable", "as_of": self._last_tried_at, "note": self._last_error}
        if self._last_error:
            return {"state": "stale", "as_of": self._last_ok_at, "note": self._last_error}
        return {"state": "live", "as_of": self._last_ok_at, "note": f"{self._calls} calls ok"}

    def close(self) -> None:
        with self._lock:
            proc, self._proc, self._initialized = self._proc, None, False
        if proc is not None and proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=3.0)
            except subprocess.TimeoutExpired:
                proc.kill()
