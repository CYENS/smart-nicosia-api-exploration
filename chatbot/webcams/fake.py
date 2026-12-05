"""The fake provider: the inventory's cameras with generated pictures, for every test, every
browser check and every screenshot (the repository is public: no real webcam picture is ever
stored or committed). Pictures are SVG scenes drawn here, served by `/api/webcams/fake/{id}.svg`,
with links that run out after ten minutes like Windy's free tier, so the renewal is exercised.

Two cameras are set apart so every state shows: one stale (its last picture three days old) and
one offline (its generated timelapse stands in for the player). The link-only cameras of the
other operators stay links, so all three ways of showing a camera are exercised.
"""

from __future__ import annotations

import hashlib
import math
import random
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

from chatbot.settings import TIMEZONE
from chatbot.webcams.model import Cam, iso, status_of

TZ = ZoneInfo(TIMEZONE)
TOKEN_S = 600
STEP_MIN = 5  # a new picture every five minutes
STALE_ID = "webcam-windy-1656239810"  # Ayia Napa: its last picture three days ago
OFFLINE_ID = "webcam-windy-1793900316"  # Vavatsinia village: taken down
CREDIT = "Generated test pictures (fake provider), not a real camera"
W, H = 800, 450


def taken_at(cam_id: str, now: datetime) -> datetime:
    t = now.replace(second=0, microsecond=0)
    t -= timedelta(minutes=t.minute % STEP_MIN)
    if cam_id == STALE_ID:
        t -= timedelta(days=3, hours=2)
    if cam_id == OFFLINE_ID:
        t -= timedelta(days=12)
    return t


def cameras(inventory: list[Cam], now: datetime) -> list[Cam]:
    out = []
    for cam in inventory:
        c = dict(cam)
        if not c.get("windy_id"):  # the link-only cameras stay links, so every way of showing is tried
            out.append(c)
            continue
        taken = taken_at(c["id"], now)
        active = c["id"] != OFFLINE_ID
        stamp = int(taken.timestamp())
        c.update({
            "source": "fake", "operator": "Test pictures", "operator_url": None, "credit": CREDIT,
            # A generated timelapse stands in for the operator's player, so no real picture is
            # ever on screen in a check or a screenshot.
            "player_url": f"/api/webcams/fake/{c['id']}/player", "live_player_url": None,
            "show": "image" if active else "player",
            "image_url": f"/api/webcams/fake/{c['id']}.svg?t={stamp}" if active else None,
            "thumb_url": f"/api/webcams/fake/{c['id']}.svg?t={stamp}&thumb=1" if active else None,
            "image_size": [W, H] if active else None,
            "taken_at": iso(taken), "expires_at": iso(now + timedelta(seconds=TOKEN_S)) if active else None,
            "active": active, "status": status_of(taken, now, active),
            "terms": "A generated picture for tests and screenshots; the real camera is on the operator's page.",
        })
        out.append(c)
    return out


def _rng(cam_id: str) -> random.Random:
    return random.Random(int(hashlib.sha1(cam_id.encode()).hexdigest()[:8], 16))


def _sky(hour: float) -> tuple[str, str, float]:
    """Top and horizon colours of the sky, and how light the land is, at a local hour."""
    if hour < 5.5 or hour >= 19.5:
        return "#0b1426", "#1b2a46", 0.25
    if hour < 7.5:
        return "#2b4a7a", "#f2a06b", 0.6
    if hour >= 17.5:
        return "#3a4f82", "#f39a5d", 0.6
    return "#4f8fd6", "#cfe4f6", 1.0


def _shade(hex_color: str, k: float) -> str:
    r, g, b = (int(hex_color[i:i + 2], 16) for i in (1, 3, 5))
    return "#{:02x}{:02x}{:02x}".format(*(max(0, min(255, round(c * k))) for c in (r, g, b)))


def _ridge(rng: random.Random, base: float, rough: float, n: int = 14) -> str:
    pts = [(0, H)]
    for i in range(n + 1):
        x = W * i / n
        y = base + rough * (math.sin(i * 0.9 + rng.random() * 2) * 0.6 + rng.random() - 0.5)
        pts.append((round(x), round(y)))
    pts.append((W, H))
    return " ".join(f"{x},{y}" for x, y in pts)


def svg(cam: Cam, at: datetime, thumb: bool = False) -> str:
    """A calm generated scene of what the camera shows, at the local hour it was taken, marked
    as a test picture with its time."""
    rng = _rng(cam["id"])
    local = at.astimezone(TZ)
    hour = local.hour + local.minute / 60
    top, horizon, light = _sky(hour)
    shows = cam.get("shows") or "town"
    parts = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" width="{W // 2 if thumb else W}" '
             f'height="{H // 2 if thumb else H}" role="img" aria-label="Generated test picture">',
             '<defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1">'
             f'<stop offset="0" stop-color="{top}"/><stop offset="1" stop-color="{horizon}"/></linearGradient></defs>',
             f'<rect width="{W}" height="{H}" fill="url(#s)"/>']
    if light < 0.5:
        parts += [f'<circle cx="{rng.randint(80, W - 80)}" cy="{rng.randint(20, 140)}" r="1.4" fill="#e4ebf4" opacity="0.7"/>'
                  for _ in range(40)]
        parts.append(f'<circle cx="{W * 0.78:.0f}" cy="90" r="22" fill="#e9eef7" opacity="0.85"/>')
    else:
        parts.append(f'<circle cx="{W * (0.2 + (hour - 6) / 16):.0f}" cy="{120 - 60 * math.sin(math.pi * (hour - 6) / 13):.0f}" '
                     'r="26" fill="#ffe7b0" opacity="0.9"/>')
    for i in range(3):  # clouds
        cx, cy = rng.randint(60, W - 60), rng.randint(60, 170)
        parts.append(f'<ellipse cx="{cx}" cy="{cy}" rx="{rng.randint(50, 110)}" ry="{rng.randint(12, 22)}" '
                     f'fill="#ffffff" opacity="{0.35 * light:.2f}"/>')
    if shows in ("mountain", "ski_slope"):
        parts.append(f'<polygon points="{_ridge(rng, 230, 70)}" fill="{_shade("#5d7186", light)}"/>')
        parts.append(f'<polygon points="{_ridge(rng, 300, 40)}" fill="{_shade("#3f5a45", light)}"/>')
        if shows == "ski_slope":
            parts.append(f'<polygon points="120,{H} 420,250 520,250 760,{H}" fill="{_shade("#eef3f8", light)}"/>')
        parts.append(f'<polygon points="{_ridge(rng, 370, 25)}" fill="{_shade("#2f4636", light)}"/>')
    elif shows == "coast":
        parts.append(f'<rect y="260" width="{W}" height="{H - 260}" fill="{_shade("#2f6f9f", light)}"/>')
        for i in range(6):
            y = 280 + i * 26
            parts.append(f'<line x1="0" y1="{y}" x2="{W}" y2="{y}" stroke="#ffffff" stroke-opacity="{0.12 * light:.2f}" stroke-width="2"/>')
        parts.append(f'<polygon points="0,{H} 0,330 220,360 340,{H}" fill="{_shade("#d9c79e", light)}"/>')
    else:
        parts.append(f'<polygon points="{_ridge(rng, 260, 30)}" fill="{_shade("#6b7b8c", light)}"/>')
        x = 0
        while x < W:
            w, h = rng.randint(30, 70), rng.randint(40, 140)
            parts.append(f'<rect x="{x}" y="{H - 60 - h}" width="{w}" height="{h + 60}" fill="{_shade("#c9c2b4", light * 0.9)}"/>')
            if light < 0.5:
                parts.append(f'<rect x="{x + 8}" y="{H - 40 - h}" width="6" height="6" fill="#ffae45" opacity="0.8"/>')
            x += w + rng.randint(2, 10)
    stamp = local.strftime("%a %d %b %H:%M")
    parts.append(f'<rect x="16" y="{H - 52}" width="300" height="36" rx="6" fill="#0e1828" opacity="0.72"/>')
    parts.append(f'<text x="28" y="{H - 28}" font-family="Sofia Sans, sans-serif" font-size="18" fill="#e4ebf4">'
                 f'Test picture, {stamp}</text>')
    parts.append("</svg>")
    return "".join(parts)


def player(cam: Cam, now: datetime) -> str:
    """A stand-in for the operator's timelapse player: the last day's generated pictures, every
    two hours, played in turn (a still frame under reduced motion)."""
    frames = [now - timedelta(hours=h) for h in range(24, -1, -2)]
    imgs = "".join(f'<img src="/api/webcams/fake/{cam["id"]}.svg?t={int(f.timestamp())}" alt="" '
                   f'style="animation-delay:{i * 0.6:.1f}s">' for i, f in enumerate(frames))
    n = len(frames)
    return ("<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><title>Test timelapse</title><style>"
            "html,body{margin:0;height:100%;background:#0e1828;overflow:hidden}"
            ".f{position:relative;width:100%;height:100%}"
            f".f img{{position:absolute;inset:0;width:100%;height:100%;object-fit:contain;opacity:0;"
            f"animation:show {n * 0.6:.1f}s steps(1) infinite}}"
            f"@keyframes show{{0%{{opacity:1}}{100 / n:.2f}%{{opacity:0}}100%{{opacity:0}}}}"
            "@media (prefers-reduced-motion: reduce){.f img{animation:none}.f img:last-child{opacity:1}}"
            "p{position:absolute;left:12px;top:8px;margin:0;font:14px 'Sofia Sans',sans-serif;color:#e4ebf4;"
            "background:#0e1828b8;padding:4px 8px;border-radius:6px}"
            f"</style></head><body><div class=\"f\">{imgs}</div><p>Test timelapse of the last day</p></body></html>")
