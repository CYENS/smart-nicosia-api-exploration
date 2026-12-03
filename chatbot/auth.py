"""Env-seeded stateless cookie authentication, /login, /logout, and scrypt CLI."""

from __future__ import annotations

import argparse
import base64
import binascii
import getpass
import hashlib
import hmac
import html
import json
import logging
import os
import secrets
import sys
import time
from collections.abc import Mapping
from urllib.parse import parse_qs, quote

from fastapi import APIRouter, Request
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse, Response

from chatbot.ratelimit import SlidingWindowLimiter, client_ip_from_headers, trust_proxy

log = logging.getLogger("chatbot")

COOKIE_NAME = "nicosia_session"
SCRYPT_N = 16384
SCRYPT_R = 8
SCRYPT_P = 1
SCRYPT_DKLEN = 32
EXEMPT_PATHS = frozenset({"/healthz", "/login", "/logout"})

login_limiter = SlidingWindowLimiter()
_warned_ephemeral_secret = False


def _b64e(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _b64d(text: str) -> bytes:
    pad = "=" * (-len(text) % 4)
    return base64.urlsafe_b64decode((text + pad).encode("ascii"))


def hash_password(password: str) -> str:
    """Hash `password` with scrypt for storage in CHATBOT_USERS."""
    salt = secrets.token_bytes(16)
    dk = hashlib.scrypt(
        password.encode("utf-8"),
        salt=salt,
        n=SCRYPT_N,
        r=SCRYPT_R,
        p=SCRYPT_P,
        dklen=SCRYPT_DKLEN,
    )
    return f"scrypt${SCRYPT_N}${SCRYPT_R}${SCRYPT_P}${_b64e(salt)}${_b64e(dk)}"


def verify_password(given: str, stored: str) -> bool:
    """Verify `given` against a scrypt$... hash or plaintext secret."""
    if not stored:
        return False
    if stored.startswith("scrypt$"):
        parts = stored.split("$")
        if len(parts) != 6:
            return False
        _, n_s, r_s, p_s, salt_b64, dk_b64 = parts
        try:
            n, r, p = int(n_s), int(r_s), int(p_s)
            if n <= 1 or r <= 0 or p <= 0:
                return False
            salt = _b64d(salt_b64)
            expected = _b64d(dk_b64)
            if not salt or not expected:
                return False
            derived = hashlib.scrypt(
                given.encode("utf-8"),
                salt=salt,
                n=n,
                r=r,
                p=p,
                dklen=len(expected),
                maxmem=64 * 1024 * 1024,
            )
        except (ValueError, TypeError, binascii.Error):
            return False
        return secrets.compare_digest(derived, expected)
    return secrets.compare_digest(given.encode("utf-8"), stored.encode("utf-8"))


_DUMMY_HASH = hash_password("dummy-timing-guard")


def load_users() -> tuple[str, dict[str, str]]:
    """Return (mode, users) from CHATBOT_USERS or CHATBOT_USERNAME/CHATBOT_PASSWORD."""
    raw_users = (os.environ.get("CHATBOT_USERS") or "").strip()
    if raw_users:
        users: dict[str, str] = {}
        for chunk in raw_users.replace("\n", ",").split(","):
            entry = chunk.strip()
            if not entry or ":" not in entry:
                continue
            name, _, secret = entry.partition(":")
            name = name.strip()
            secret = secret.strip()
            if name and secret:
                users[name] = secret
        if users:
            return "cookie", users

    password = os.environ.get("CHATBOT_PASSWORD") or ""
    username = (os.environ.get("CHATBOT_USERNAME") or "").strip()
    if username and password:
        return "cookie", {username: password}
    if password:
        return "cookie", {"*": password}
    return "off", {}


def check_credentials(username: str, password: str, users: dict[str, str]) -> str | None:
    """Return canonical username when credentials are valid, otherwise None."""
    if not users:
        return None
    u = username.strip()
    if "*" in users and len(users) == 1:
        if verify_password(password, users["*"]):
            return u or "guest"
        return None
    stored = users.get(u)
    if stored is None:
        verify_password(password, _DUMMY_HASH)
        return None
    if verify_password(password, stored):
        return u
    return None


def session_secret(users: dict[str, str]) -> bytes:
    """Derive signing key from CHATBOT_SESSION_SECRET, falling back deterministically."""
    global _warned_ephemeral_secret
    explicit = (os.environ.get("CHATBOT_SESSION_SECRET") or "").strip()
    if explicit:
        return hashlib.sha256(explicit.encode("utf-8")).digest()
    if not _warned_ephemeral_secret:
        _warned_ephemeral_secret = True
        log.warning("CHATBOT_SESSION_SECRET is not set; set it in .env for production")
    canonical = json.dumps(sorted(users.items()), separators=(",", ":"))
    return hashlib.sha256(("nicosia-session:" + canonical).encode("utf-8")).digest()


def session_ttl_s() -> int:
    raw = (os.environ.get("CHATBOT_SESSION_TTL_DAYS") or "7").strip()
    try:
        days = float(raw)
    except ValueError:
        days = 7.0
    return max(300, int(days * 86400))


def sign_session(
    username: str,
    secret: bytes,
    *,
    ttl_s: int | None = None,
    now: int | None = None,
) -> str:
    """Create a stateless HMAC-SHA256 signed session cookie value."""
    issued = int(time.time()) if now is None else int(now)
    ttl = session_ttl_s() if ttl_s is None else ttl_s
    payload = json.dumps({"u": username, "iat": issued, "exp": issued + ttl}, separators=(",", ":")).encode("utf-8")
    payload_b64 = _b64e(payload)
    sig = hmac.new(secret, payload_b64.encode("ascii"), "sha256").digest()
    return f"{payload_b64}.{_b64e(sig)}"


def verify_session(
    token: str | None,
    secret: bytes,
    users: dict[str, str],
    *,
    now: int | None = None,
) -> str | None:
    """Validate a signed session token and verify the user still exists."""
    if not token or token.count(".") != 1:
        return None
    payload_b64, sig_b64 = token.split(".", 1)
    if not payload_b64 or not sig_b64:
        return None
    try:
        expected_sig = hmac.new(secret, payload_b64.encode("ascii"), "sha256").digest()
        given_sig = _b64d(sig_b64)
    except (ValueError, UnicodeEncodeError, binascii.Error):
        return None
    if not secrets.compare_digest(given_sig, expected_sig):
        return None
    try:
        data = json.loads(_b64d(payload_b64).decode("utf-8"))
    except (ValueError, UnicodeDecodeError, binascii.Error):
        return None
    if not isinstance(data, dict):
        return None
    user = data.get("u")
    exp = data.get("exp")
    if not isinstance(user, str) or not user or isinstance(exp, bool) or not isinstance(exp, (int, float)):
        return None
    current = int(time.time()) if now is None else int(now)
    if exp <= current:
        return None
    if "*" not in users and user not in users:
        return None
    return user


def parse_cookies(header: str) -> dict[str, str]:
    """Parse an HTTP Cookie header into a dict of name -> value."""
    out: dict[str, str] = {}
    for part in header.split(";"):
        name, sep, val = part.strip().partition("=")
        if sep and name:
            out[name.strip()] = val.strip()
    return out


def _headers_dict(raw_headers) -> dict[str, str]:
    out: dict[str, str] = {}
    items = raw_headers.items() if isinstance(raw_headers, Mapping) else (raw_headers or ())
    for k, v in items:
        key = k.decode("latin-1") if isinstance(k, (bytes, bytearray)) else str(k)
        val = v.decode("latin-1") if isinstance(v, (bytes, bytearray)) else str(v)
        out[key.lower()] = val
    return out


def is_secure_request(headers: dict[str, str], scheme: str) -> bool:
    """Determine whether the session cookie should carry the Secure attribute."""
    explicit = (os.environ.get("CHATBOT_COOKIE_SECURE") or "").strip().lower()
    if explicit in ("1", "true", "yes", "on"):
        return True
    if explicit in ("0", "false", "no", "off"):
        return False
    if scheme.lower() == "https":
        return True
    if trust_proxy():
        proto = headers.get("x-forwarded-proto", "").split(",", 1)[0].strip().lower()
        return proto == "https"
    return False


def safe_next(raw: str | None) -> str:
    """Validate an in-app post-login redirect target, preventing open redirects."""
    if not raw or not isinstance(raw, str):
        return "/"
    candidate = raw.strip()
    if (
        not candidate.startswith("/")
        or candidate.startswith("//")
        or "\\" in candidate
        or "\r" in candidate
        or "\n" in candidate
    ):
        return "/"
    path_only = candidate.split("?", 1)[0].split("#", 1)[0]
    if path_only in ("/login", "/logout"):
        return "/"
    return candidate


def basic_user(authorization: str | None, users: dict[str, str]) -> str | None:
    """Authenticate an optional Authorization: Basic header against seeded users."""
    scheme, _, token = (authorization or "").partition(" ")
    if scheme.lower() != "basic" or not token:
        return None
    try:
        decoded = base64.b64decode(token, validate=True).decode("utf-8")
    except (binascii.Error, UnicodeDecodeError):
        return None
    if ":" not in decoded:
        return None
    user, _, pw = decoded.partition(":")
    return check_credentials(user, pw, users)


def _login_limits() -> tuple[int, float]:
    raw_max = (os.environ.get("CHATBOT_LOGIN_MAX_ATTEMPTS") or "5").strip()
    raw_win = (os.environ.get("CHATBOT_LOGIN_WINDOW_S") or "900").strip()
    try:
        max_attempts = max(1, int(raw_max))
    except ValueError:
        max_attempts = 5
    try:
        window_s = max(1.0, float(raw_win))
    except ValueError:
        window_s = 900.0
    return max_attempts, window_s


def _render_page(title: str, body: str) -> str:
    return f"""<!doctype html>
<html lang="en" class="dark">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>{html.escape(title)}</title>
  <style>
    :root {{
      --night: #0e1828;
      --console: #15233a;
      --raised: #1c2d48;
      --line: rgb(138 160 190 / 0.2);
      --ink: #e4ebf4;
      --muted: #8798b0;
      --sodium: #ffae45;
      --sodium-ink: #121a28;
      --signal: #ff5a4e;
      color-scheme: dark;
    }}
    * {{ box-sizing: border-box; }}
    body {{
      margin: 0;
      min-height: 100vh;
      display: grid;
      place-items: center;
      padding: 20px;
      background: radial-gradient(circle at 50% 15%, #162640 0%, var(--night) 65%);
      color: var(--ink);
      font: 15px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
    }}
    .card {{
      width: 100%;
      max-width: 380px;
      background: var(--console);
      border: 1px solid var(--line);
      border-radius: 14px;
      padding: 28px 24px;
      box-shadow: 0 20px 50px rgb(0 0 0 / 0.45);
    }}
    .badge {{
      display: inline-flex;
      align-items: center;
      gap: 8px;
      font-size: 12px;
      color: var(--muted);
      margin-bottom: 10px;
    }}
    .dot {{
      width: 8px;
      height: 8px;
      border-radius: 999px;
      background: var(--sodium);
      box-shadow: 0 0 10px var(--sodium);
    }}
    h1 {{
      margin: 0 0 6px;
      font-size: 21px;
      font-weight: 600;
      letter-spacing: -0.01em;
    }}
    p.sub {{
      margin: 0 0 20px;
      font-size: 13px;
      color: var(--muted);
    }}
    .alert {{
      margin: 0 0 16px;
      padding: 10px 12px;
      border-radius: 8px;
      background: rgb(255 90 78 / 0.14);
      border: 1px solid rgb(255 90 78 / 0.45);
      color: #ffd5d1;
      font-size: 13px;
    }}
    label {{
      display: block;
      font-size: 13px;
      font-weight: 500;
      color: var(--ink);
      margin-bottom: 6px;
    }}
    .field {{ margin-bottom: 14px; }}
    .hint {{
      margin: 4px 0 0;
      font-size: 12px;
      color: var(--muted);
    }}
    input[type="text"],
    input[type="password"] {{
      width: 100%;
      padding: 10px 12px;
      border-radius: 8px;
      border: 1px solid var(--line);
      background: var(--raised);
      color: var(--ink);
      font: inherit;
    }}
    input:focus-visible,
    button:focus-visible,
    a:focus-visible {{
      outline: 2px solid var(--sodium);
      outline-offset: 2px;
    }}
    .btn {{
      display: inline-flex;
      justify-content: center;
      align-items: center;
      width: 100%;
      padding: 10px 16px;
      border-radius: 8px;
      border: 1px solid transparent;
      background: var(--sodium);
      color: var(--sodium-ink);
      font: inherit;
      font-weight: 600;
      cursor: pointer;
      text-decoration: none;
      margin-top: 6px;
    }}
    .btn:hover {{ filter: brightness(1.06); }}
    .btn-ghost {{
      background: transparent;
      border-color: var(--line);
      color: var(--ink);
      margin-top: 10px;
    }}
    .btn-ghost:hover {{ background: var(--raised); }}
    @media (prefers-reduced-motion: reduce) {{
      * {{ transition: none !important; animation: none !important; }}
    }}
  </style>
</head>
<body>
  <main class="card">
    {body}
  </main>
</body>
</html>
"""


def render_login_html(
    *,
    next_path: str = "/",
    username: str = "",
    error: str | None = None,
    any_username: bool = False,
) -> str:
    err_html = f'<div class="alert" role="alert" aria-live="polite">{html.escape(error)}</div>' if error else ""
    req_attr = "" if any_username else "required"
    hint_html = '<p class="hint">Any username works with the shared password.</p>' if any_username else ""
    body = f"""
    <div class="badge"><span class="dot" aria-hidden="true"></span><span>Nicosia digital twin</span></div>
    <h1>Sign in</h1>
    <p class="sub">Enter your colleague credentials to open the control room.</p>
    {err_html}
    <form method="post" action="/login">
      <input type="hidden" name="next" value="{html.escape(next_path)}">
      <div class="field">
        <label for="username">Username</label>
        <input id="username" name="username" type="text" autocomplete="username" autofocus {req_attr} value="{html.escape(username)}">
        {hint_html}
      </div>
      <div class="field">
        <label for="password">Password</label>
        <input id="password" name="password" type="password" autocomplete="current-password" required>
      </div>
      <button class="btn" type="submit">Sign in</button>
    </form>
    """
    return _render_page("Sign in, Nicosia digital twin", body)


def render_signed_in_html(username: str, next_path: str) -> str:
    body = f"""
    <div class="badge"><span class="dot" aria-hidden="true"></span><span>Nicosia digital twin</span></div>
    <h1>Signed in as {html.escape(username)}</h1>
    <p class="sub">Your session is active on this browser.</p>
    <a class="btn" href="{html.escape(next_path)}">Open Nicosia digital twin</a>
    <form method="post" action="/logout">
      <button class="btn btn-ghost" type="submit">Sign out</button>
    </form>
    """
    return _render_page("Session, Nicosia digital twin", body)


def _authenticated_user(headers: dict[str, str], users: dict[str, str]) -> str | None:
    cookies = parse_cookies(headers.get("cookie", ""))
    token = cookies.get(COOKIE_NAME)
    if token:
        user = verify_session(token, session_secret(users), users)
        if user is not None:
            return user
    return basic_user(headers.get("authorization"), users)


class AuthMiddleware:
    """Cookie and Basic auth gate for the site and API when seeded users are configured."""

    def __init__(self, app) -> None:
        self.app = app

    async def __call__(self, scope, receive, send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        path = scope.get("path") or "/"
        if path in EXEMPT_PATHS:
            await self.app(scope, receive, send)
            return

        mode, users = load_users()
        if mode == "off":
            await self.app(scope, receive, send)
            return

        headers = _headers_dict(scope.get("headers"))
        user = _authenticated_user(headers, users)
        if user is not None:
            scope.setdefault("state", {})["user"] = user
            await self.app(scope, receive, send)
            return

        if path.startswith("/api/"):
            resp = JSONResponse(
                {"detail": "Sign in required.", "login_url": "/login"},
                status_code=401,
                headers={"Cache-Control": "no-store"},
            )
            await resp(scope, receive, send)
            return

        raw_qs = (scope.get("query_string") or b"").decode("latin-1")
        target = safe_next(f"{path}?{raw_qs}" if raw_qs else path)
        resp = RedirectResponse(
            url=f"/login?next={quote(target, safe='/?=&')}",
            status_code=302,
            headers={"Cache-Control": "no-store"},
        )
        await resp(scope, receive, send)


router = APIRouter()


@router.get("/login")
def login_page(request: Request, next: str | None = None) -> Response:
    next_path = safe_next(next)
    mode, users = load_users()
    if mode == "off":
        return RedirectResponse(url=next_path, status_code=302, headers={"Cache-Control": "no-store"})
    headers = _headers_dict(request.headers)
    user = _authenticated_user(headers, users)
    if user is not None:
        return HTMLResponse(render_signed_in_html(user, next_path), headers={"Cache-Control": "no-store"})
    any_username = "*" in users and len(users) == 1
    return HTMLResponse(
        render_login_html(next_path=next_path, any_username=any_username),
        headers={"Cache-Control": "no-store"},
    )


@router.post("/login")
async def login_submit(request: Request) -> Response:
    if (request.headers.get("sec-fetch-site") or "").lower() == "cross-site":
        return HTMLResponse("Cross-site login blocked.", status_code=403, headers={"Cache-Control": "no-store"})

    mode, users = load_users()
    if mode == "off":
        return RedirectResponse(url="/", status_code=303, headers={"Cache-Control": "no-store"})

    raw_body = (await request.body()).decode("utf-8", errors="replace")
    form = parse_qs(raw_body, keep_blank_values=True)
    username = (form.get("username") or [""])[0]
    password = (form.get("password") or [""])[0]
    next_path = safe_next((form.get("next") or ["/"])[0])
    any_username = "*" in users and len(users) == 1

    headers = _headers_dict(request.headers)
    peer = request.client.host if request.client else None
    ip = client_ip_from_headers(headers, peer)
    max_attempts, window_s = _login_limits()

    allowed, retry_after = login_limiter.check(ip, max_attempts, window_s)
    if not allowed:
        return HTMLResponse(
            render_login_html(
                next_path=next_path,
                username=username,
                error="Too many failed sign-in attempts. Wait a few minutes and try again.",
                any_username=any_username,
            ),
            status_code=429,
            headers={"Cache-Control": "no-store", "Retry-After": str(retry_after)},
        )

    authed = check_credentials(username, password, users)
    if authed is None:
        login_limiter.record(ip, window_s)
        return HTMLResponse(
            render_login_html(
                next_path=next_path,
                username=username,
                error="Invalid username or password.",
                any_username=any_username,
            ),
            status_code=401,
            headers={"Cache-Control": "no-store"},
        )

    login_limiter.clear(ip)
    ttl_s = session_ttl_s()
    token = sign_session(authed, session_secret(users), ttl_s=ttl_s)
    secure = is_secure_request(headers, request.url.scheme)
    resp = RedirectResponse(url=next_path, status_code=303, headers={"Cache-Control": "no-store"})
    resp.set_cookie(
        key=COOKIE_NAME,
        value=token,
        max_age=ttl_s,
        path="/",
        httponly=True,
        samesite="lax",
        secure=secure,
    )
    return resp


@router.post("/logout")
def logout(request: Request) -> Response:
    if (request.headers.get("sec-fetch-site") or "").lower() == "cross-site":
        return HTMLResponse("Cross-site logout blocked.", status_code=403, headers={"Cache-Control": "no-store"})
    headers = _headers_dict(request.headers)
    secure = is_secure_request(headers, request.url.scheme)
    resp = RedirectResponse(url="/login", status_code=303, headers={"Cache-Control": "no-store"})
    resp.delete_cookie(
        key=COOKIE_NAME,
        path="/",
        httponly=True,
        samesite="lax",
        secure=secure,
    )
    return resp


def _cli(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m chatbot.auth", description="Manage seeded credentials.")
    sub = parser.add_subparsers(dest="cmd", required=True)

    hash_p = sub.add_parser("hash", help="Hash a user password for CHATBOT_USERS.")
    hash_p.add_argument("username", help="Username for CHATBOT_USERS (e.g. cyens).")
    hash_p.add_argument("--password", help="Password (reads from prompt if omitted).")

    sub.add_parser("secret", help="Generate a random CHATBOT_SESSION_SECRET.")

    args = parser.parse_args(argv)
    if args.cmd == "secret":
        print(f"CHATBOT_SESSION_SECRET={secrets.token_hex(32)}")
        return 0
    if args.cmd == "hash":
        username = args.username.strip()
        if not username or ":" in username or "," in username:
            print("error: username must be non-empty and cannot contain ':' or ','", file=sys.stderr)
            return 2
        pw = args.password if args.password is not None else getpass.getpass(f"Password for {username}: ")
        if not pw:
            print("error: password cannot be empty", file=sys.stderr)
            return 2
        print(f"{username}:{hash_password(pw)}")
        return 0
    return 1


if __name__ == "__main__":
    raise SystemExit(_cli())
