"""Tests for cookie auth, login/chat rate limiting, proxy IP trust, and hot DuckDB backups."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
from types import SimpleNamespace

import duckdb
import pytest
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient

from chatbot import auth
from chatbot.ratelimit import ChatLimiter, SlidingWindowLimiter, client_ip
from chatbot.routes import chat as chat_route
from collector import db
from collector.backup import snapshot_db


def _clear_auth_env(monkeypatch):
    for key in (
        "CHATBOT_USERS",
        "CHATBOT_USERNAME",
        "CHATBOT_PASSWORD",
        "CHATBOT_SESSION_SECRET",
        "CHATBOT_SESSION_TTL_DAYS",
        "CHATBOT_COOKIE_SECURE",
        "CHATBOT_TRUST_PROXY",
        "CHATBOT_LOGIN_MAX_ATTEMPTS",
        "CHATBOT_LOGIN_WINDOW_S",
    ):
        monkeypatch.delenv(key, raising=False)


def _mini_app() -> FastAPI:
    app = FastAPI()
    app.add_middleware(auth.AuthMiddleware)
    app.include_router(auth.router)

    @app.api_route("/healthz", methods=["GET", "HEAD"])
    def healthz():
        return JSONResponse({"ok": True})

    @app.get("/")
    def index(request: Request):
        return JSONResponse({"page": "home", "user": getattr(request.state, "user", None)})

    @app.get("/api/health")
    def api_health(request: Request):
        return JSONResponse({"ok": True, "user": getattr(request.state, "user", None)})

    return app


def test_password_hashing_and_malformed_hashes():
    hashed = auth.hash_password("colleague-secret")
    assert hashed.startswith("scrypt$16384$8$1$")
    assert auth.verify_password("colleague-secret", hashed)
    assert not auth.verify_password("wrong", hashed)
    assert auth.verify_password("plain", "plain")
    assert not auth.verify_password("plain", "")
    for bad in ("scrypt$", "scrypt$1$8$1$aa$bb", "scrypt$notint$8$1$aa$bb", "scrypt$16384$8$1$%%%$%%%"):
        assert not auth.verify_password("anything", bad)


def test_load_users_and_check_credentials(monkeypatch):
    _clear_auth_env(monkeypatch)
    assert auth.load_users() == ("off", {})

    h1 = auth.hash_password("pw1")
    h2 = auth.hash_password("pw2")
    monkeypatch.setenv("CHATBOT_USERS", f"alice:{h1}, bob:{h2}")
    mode, users = auth.load_users()
    assert mode == "cookie" and set(users) == {"alice", "bob"}
    assert auth.check_credentials("alice", "pw1", users) == "alice"
    assert auth.check_credentials("bob", "pw2", users) == "bob"
    assert auth.check_credentials("alice", "pw2", users) is None
    assert auth.check_credentials("unknown", "pw1", users) is None

    monkeypatch.delenv("CHATBOT_USERS")
    monkeypatch.setenv("CHATBOT_USERNAME", "team")
    monkeypatch.setenv("CHATBOT_PASSWORD", "shared")
    mode, users = auth.load_users()
    assert mode == "cookie" and users == {"team": "shared"}
    assert auth.check_credentials("team", "shared", users) == "team"
    assert auth.check_credentials("other", "shared", users) is None

    monkeypatch.delenv("CHATBOT_USERNAME")
    mode, users = auth.load_users()
    assert mode == "cookie" and users == {"*": "shared"}
    assert auth.check_credentials("", "shared", users) == "guest"
    assert auth.check_credentials("maria", "shared", users) == "maria"


def test_session_signing_verification_and_revocation():
    secret = b"0" * 32
    users = {"alice": "h1"}
    tok = auth.sign_session("alice", secret, ttl_s=600, now=1_000_000)
    assert auth.verify_session(tok, secret, users, now=1_000_100) == "alice"
    assert auth.verify_session(tok, secret, users, now=1_000_600) is None
    assert auth.verify_session(tok + "x", secret, users, now=1_000_100) is None
    assert auth.verify_session(tok, b"1" * 32, users, now=1_000_100) is None
    assert auth.verify_session(tok, secret, {"bob": "h2"}, now=1_000_100) is None


def test_safe_next_prevents_open_redirects():
    assert auth.safe_next("/") == "/"
    assert auth.safe_next("/admin?tab=jobs") == "/admin?tab=jobs"
    for bad in (None, "", "https://evil.example", "//evil.example", "/\\evil", "/login", "/logout", "/a\r\nb"):
        assert auth.safe_next(bad) == "/"


def test_cookie_login_flow_healthz_rate_limit_and_logout(monkeypatch):
    _clear_auth_env(monkeypatch)
    monkeypatch.setattr(auth, "login_limiter", SlidingWindowLimiter())
    monkeypatch.setenv("CHATBOT_USERS", f"cyens:{auth.hash_password('nicosia2026')}")
    monkeypatch.setenv("CHATBOT_SESSION_SECRET", "test-session-secret")
    monkeypatch.setenv("CHATBOT_LOGIN_MAX_ATTEMPTS", "2")
    monkeypatch.setenv("CHATBOT_TRUST_PROXY", "1")

    client = TestClient(_mini_app())

    # /healthz stays open without auth
    hz = client.get("/healthz")
    assert hz.status_code == 200 and hz.json() == {"ok": True}

    # /api/* returns 401 JSON; / redirects to /login
    assert client.get("/api/health").status_code == 401
    home_anon = client.get("/", follow_redirects=False)
    assert home_anon.status_code == 302
    assert home_anon.headers["location"] == "/login?next=/"

    login_get = client.get("/login")
    assert login_get.status_code == 200
    assert "Sign in" in login_get.text
    assert "\u2014" not in login_get.text and "\u2013" not in login_get.text

    # Failed attempts trigger 429 lockout
    bad1 = client.post("/login", data={"username": "cyens", "password": "wrong", "next": "/"})
    assert bad1.status_code == 401
    bad2 = client.post("/login", data={"username": "cyens", "password": "wrong", "next": "/"})
    assert bad2.status_code == 401
    locked = client.post("/login", data={"username": "cyens", "password": "nicosia2026", "next": "/"})
    assert locked.status_code == 429 and "Retry-After" in locked.headers

    # Proxy X-Forwarded-Proto: https triggers Secure attribute even on internal HTTP
    https_probe = client.post(
        "/login",
        data={"username": "cyens", "password": "nicosia2026", "next": "/admin"},
        headers={"X-Real-IP": "198.51.100.41", "X-Forwarded-Proto": "https"},
        follow_redirects=False,
    )
    assert https_probe.status_code == 303
    assert "Secure" in https_probe.headers["set-cookie"]

    # Full HTTPS client carries the Secure cookie across requests
    https_client = TestClient(_mini_app(), base_url="https://testserver")
    ok = https_client.post(
        "/login",
        data={"username": "cyens", "password": "nicosia2026", "next": "/admin"},
        headers={"X-Real-IP": "198.51.100.42", "X-Forwarded-Proto": "https"},
        follow_redirects=False,
    )
    assert ok.status_code == 303
    assert ok.headers["location"] == "/admin"
    set_cookie = ok.headers["set-cookie"]
    assert "nicosia_session=" in set_cookie
    assert "HttpOnly" in set_cookie
    assert "SameSite=lax" in set_cookie
    assert "Secure" in set_cookie

    # Authenticated requests succeed and populate request.state.user
    api_ok = https_client.get("/api/health")
    assert api_ok.status_code == 200 and api_ok.json() == {"ok": True, "user": "cyens"}

    # Visiting /login while signed in shows active user and sign-out option
    signed_in_page = https_client.get("/login")
    assert signed_in_page.status_code == 200
    assert "Signed in as cyens" in signed_in_page.text
    assert "Sign out" in signed_in_page.text

    # Cross-site logout is rejected; same-origin logout clears cookie
    assert https_client.post("/logout", headers={"Sec-Fetch-Site": "cross-site"}).status_code == 403
    out = https_client.post("/logout", follow_redirects=False)
    assert out.status_code == 303 and out.headers["location"] == "/login"
    assert https_client.get("/api/health").status_code == 401


def test_proxy_ip_header_is_ignored_unless_trusted(monkeypatch):
    _clear_auth_env(monkeypatch)
    req = SimpleNamespace(
        headers={
            "cf-connecting-ip": "198.51.100.55",
            "x-real-ip": "203.0.113.9",
            "x-forwarded-for": "198.51.100.7, 10.0.0.1",
        },
        client=SimpleNamespace(host="127.0.0.1"),
    )
    assert client_ip(req) == "127.0.0.1"
    monkeypatch.setenv("CHATBOT_TRUST_PROXY", "1")
    assert client_ip(req) == "198.51.100.55"

    req_no_cf = SimpleNamespace(
        headers={"x-real-ip": "203.0.113.9", "x-forwarded-for": "198.51.100.7, 10.0.0.1"},
        client=SimpleNamespace(host="127.0.0.1"),
    )
    assert client_ip(req_no_cf) == "203.0.113.9"

    req_xff = SimpleNamespace(
        headers={"x-forwarded-for": "198.51.100.7, 10.0.0.1"},
        client=SimpleNamespace(host="127.0.0.1"),
    )
    assert client_ip(req_xff) == "198.51.100.7"


def test_chat_sse_emits_keepalive_during_slow_turn(monkeypatch):
    monkeypatch.setattr(chat_route, "CHAT_KEEPALIVE_S", 0.02)

    class _SlowAgent:
        def conversation(self, cid=None):
            return SimpleNamespace(id=cid or "c1", lock=asyncio.Lock(), runs={})

        async def run_turn(self, conv, message, context, emit, *, replace=None, images=None):
            await asyncio.sleep(0.06)
            emit({"type": "text", "text": "ok"})

    app = FastAPI()
    app.state.agent = _SlowAgent()
    app.include_router(chat_route.router)

    client = TestClient(app)
    resp = client.post("/api/chat", json={"message": "hello"})
    assert resp.status_code == 200
    assert ": keepalive\n\n" in resp.text
    events = [json.loads(line[6:]) for line in resp.text.splitlines() if line.startswith("data: ")]
    assert any(ev.get("type") == "text" and ev.get("text") == "ok" for ev in events)
    assert events[-1].get("type") == "done"


def test_chat_limiter_rate_and_concurrency():
    limiter = ChatLimiter(rate_limit=2, window_s=3600.0, max_concurrent=1)

    ok, detail, retry = limiter.acquire("alice:1.2.3.4", now=100.0)
    assert ok and detail is None and retry == 0

    # Global concurrency cap blocks second concurrent turn
    ok2, detail2, retry2 = limiter.acquire("bob:5.6.7.8", now=101.0)
    assert not ok2 and "busy" in detail2.lower() and retry2 > 0

    limiter.release()
    ok3, _, _ = limiter.acquire("alice:1.2.3.4", now=102.0)
    assert ok3
    limiter.release()

    # Third turn in window hits per-client hourly cap
    ok4, detail4, retry4 = limiter.acquire("alice:1.2.3.4", now=103.0)
    assert not ok4 and "limit" in detail4.lower() and retry4 > 0

    # Zero disables limits
    unlimited = ChatLimiter(rate_limit=0, window_s=3600.0, max_concurrent=0)
    for _ in range(5):
        assert unlimited.acquire("x", now=100.0)[0]


def test_snapshot_db_copies_duckdb_and_controls(tmp_path: Path):
    src = tmp_path / "smart_nicosia.duckdb"
    snap = tmp_path / "out" / "snapshot.duckdb"
    with db.session(src) as con:
        con.execute("INSERT INTO job_runs (job, status, rows_written) VALUES ('stream', 'ok', 42)")
    controls_src = tmp_path / "collector_controls.json"
    controls_src.write_text(json.dumps({"collecting": True}), encoding="utf-8")

    info = snapshot_db(src, snap)
    assert info["controls"] is True
    assert info["size_bytes"] > 0
    assert (tmp_path / "out" / "collector_controls.json").is_file()

    check = duckdb.connect(str(snap))
    try:
        rows = check.execute("SELECT id, job, status, rows_written FROM job_runs").fetchall()
        assert rows == [(1, "stream", "ok", 42)]
    finally:
        check.close()
