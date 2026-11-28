/* Custom visuals: model-written JavaScript in a sandboxed iframe (opaque origin, no network).
   The CSP allows only the pinned library URLs and our two inline scripts (by hash). */
import { CATEGORICAL } from "@/lib/charts"
import { RAMP, SODIUM } from "@/lib/map/engine"
import { extractVisualTimes, nicosiaDayOf, nicosiaHourOf } from "@/lib/plot-time"

/* eslint-disable @typescript-eslint/no-explicit-any */

// Libraries a custom visual may load, pinned. The sandbox's CSP allows exactly these URLs.
const VISUAL_LIBS: Record<string, string> = {
  d3: "https://cdn.jsdelivr.net/npm/d3@7.9.0/dist/d3.min.js",
  plot: "https://cdn.jsdelivr.net/npm/@observablehq/plot@0.6.17/dist/plot.umd.min.js",
  echarts: "https://cdn.jsdelivr.net/npm/echarts@5.6.0/dist/echarts.min.js",
  three: "https://cdn.jsdelivr.net/npm/three@0.159.0/build/three.min.js",
}

// What the visual's code sees as THEME: the stage's console palette.
export const VISUAL_THEME = {
  background: "#15233a", text: "#e4ebf4", muted: "#8798b0", grid: "rgba(138,160,190,0.18)",
  accent: SODIUM, ramp: RAMP, categorical: CATEGORICAL,
}

export type VisualPayload = {
  title: string; code: string; libraries: string[]; data: Record<string, unknown[]>
  data_order: string[]; layers: Record<string, unknown>; colors: Record<string, string>; height: number
  sources?: string[] // where its data and layers come from (lib/sources.ts)
}

const VISUAL_BOOT = `(function () {
  var post = function (m) { m.__visual = true; parent.postMessage(m, "*"); };
  var where = function (stack) {
    var m = /about:srcdoc:(\\d+):(\\d+)/.exec(String(stack || ""));
    return m && window.__codeLine ? " (line " + (Number(m[1]) - window.__codeLine + 1) + ")" : "";
  };
  window.__fail = function (err) {
    post({ type: "error", message: String((err && err.message) || err) + where(err && err.stack) });
  };
  window.addEventListener("error", function (e) {
    var line = e.lineno && window.__codeLine ? " (line " + (e.lineno - window.__codeLine + 1) + ")" : "";
    post({ type: "error", message: String(e.message || "error") + line });
  });
  window.addEventListener("unhandledrejection", function (e) { window.__fail(e.reason); });
  var handlers = [];
  var timeHandlers = [];
  window.highlight = function (value) { post({ type: "highlight", value: value === undefined ? null : value }); };
  window.onHighlight = function (fn) { if (typeof fn === "function") handlers.push(fn); };
  window.setTime = function (value) { post({ type: "time", value: value === undefined ? null : value }); };
  window.onTime = function (fn) { if (typeof fn === "function") timeHandlers.push(fn); };

  var overlayEl = null, lineEl = null, badgeEl = null;
  var curTime = null;
  var readMeta = function () {
    try {
      var p = document.getElementById("payload");
      return p ? JSON.parse(p.textContent) : null;
    } catch (_) { return null; }
  };
  var measurePlot = function () {
    var root = document.getElementById("root");
    if (!root) return null;
    var rr = root.getBoundingClientRect();
    if (!rr.width || !rr.height) return null;
    var combine = function (els) {
      var minL = Infinity, minT = Infinity, maxR = -Infinity, maxB = -Infinity, n = 0;
      for (var i = 0; i < els.length; i++) {
        var r = els[i].getBoundingClientRect();
        if (r.width <= 4 && r.height <= 4) continue;
        if (r.left < minL) minL = r.left;
        if (r.top < minT) minT = r.top;
        if (r.right > maxR) maxR = r.right;
        if (r.bottom > maxB) maxB = r.bottom;
        n++;
      }
      if (!n) return null;
      return { left: minL - rr.left, top: minT - rr.top, width: maxR - minL, height: maxB - minT };
    };
    var box = combine(root.querySelectorAll('svg [aria-label="x-grid"], svg [aria-label="line"], svg [aria-label="area"], svg [aria-label="bar"], svg [aria-label="dot"], svg [aria-label="rule"]'));
    if (box && box.width >= 60 && box.height >= 40) return box;
    var svg = root.querySelector("svg");
    if (svg) {
      var sr = svg.getBoundingClientRect();
      var xa = svg.querySelector('[aria-label="x-axis"], .x-axis, .axis--x');
      if (!xa) {
        var doms = svg.querySelectorAll(".domain");
        for (var j = 0; j < doms.length; j++) {
          var dr = doms[j].getBoundingClientRect();
          if (dr.width > 60 && dr.height < 20) { xa = doms[j]; break; }
        }
      }
      if (xa) {
        var xr = xa.getBoundingClientRect();
        var topY = sr.top - rr.top + 16;
        var botY = xr.top - rr.top;
        var ya = svg.querySelector('[aria-label="y-axis"], .y-axis, .axis--y');
        if (!ya) {
          var vdoms = svg.querySelectorAll(".domain");
          for (var yj = 0; yj < vdoms.length; yj++) {
            var ydr = vdoms[yj].getBoundingClientRect();
            if (ydr.height > 40 && ydr.width < 20) { ya = vdoms[yj]; break; }
          }
        }
        if (ya) {
          var yr = ya.getBoundingClientRect();
          if (yr.height >= 40) { topY = yr.top - rr.top; botY = Math.max(botY, yr.bottom - rr.top); }
        }
        var l = xr.left - rr.left;
        var w = xr.width;
        var h = botY - topY;
        if (w >= 60 && h >= 40) box = { left: l, top: topY, width: w, height: h };
      }
    }
    if (!box) {
      var canvas = root.querySelector("canvas");
      if (canvas && !window.THREE) {
        var cr = canvas.getBoundingClientRect();
        var cw = cr.width - 68, ch = cr.height - 60;
        if (cw >= 60 && ch >= 40) box = { left: cr.left - rr.left + 48, top: cr.top - rr.top + 24, width: cw, height: ch };
      }
    }
    if (!box) return null;
    var meta = readMeta();
    var times = meta && Array.isArray(meta.times) ? meta.times : [];
    var spanH = times.length >= 2 ? (times[times.length - 1] - times[0]) / 3600e3 : 0;
    if (svg && spanH > 0 && spanH <= 25) {
      var tickNodes = svg.querySelectorAll('[aria-label="x-axis tick label"] text');
      if (!tickNodes.length) {
        var xg = xa && xa.parentElement ? xa.parentElement : svg.querySelector('[aria-label="x-axis"], .x-axis, .axis--x');
        if (xg) tickNodes = xg.querySelectorAll(".tick text");
      }
      var parsedTicks = [];
      for (var ti = 0; ti < tickNodes.length; ti++) {
        var txt = (tickNodes[ti].textContent || "").trim();
        var hrVal = null;
        var ampm = /^(\\d{1,2})\\s*(AM|PM)$/i.exec(txt);
        var hm = /^(\\d{1,2}):(\\d{2})$/.exec(txt);
        var plain = /^(\\d{1,2})$/.exec(txt);
        if (ampm) {
          var h12 = Number(ampm[1]) % 12;
          hrVal = ampm[2].toUpperCase() === "PM" ? h12 + 12 : h12;
        } else if (hm) {
          var hh = Number(hm[1]), mm = Number(hm[2]);
          if (hh >= 0 && hh <= 24 && mm >= 0 && mm < 60) hrVal = hh + mm / 60;
        } else if (plain) {
          var hv = Number(plain[1]);
          if (hv >= 0 && hv <= 24) hrVal = hv;
        }
        if (hrVal !== null) {
          var tr = tickNodes[ti].getBoundingClientRect();
          if (tr.width > 0) parsedTicks.push({ cx: tr.left + tr.width / 2 - rr.left, h: hrVal });
        }
      }
      if (parsedTicks.length >= 2) {
        parsedTicks.sort(function (a, b) { return a.cx - b.cx; });
        var firstT = parsedTicks[0], lastT = parsedTicks[parsedTicks.length - 1];
        if (lastT.cx - firstT.cx >= 40 && lastT.h > firstT.h) {
          box.hourAxis = { x1: firstT.cx, h1: firstT.h, pxPerHour: (lastT.cx - firstT.cx) / (lastT.h - firstT.h) };
        }
      }
    }
    return box;
  };
  var ensureOverlay = function () {
    if (overlayEl) return;
    var root = document.getElementById("root");
    if (!root) return;
    overlayEl = document.createElement("div");
    overlayEl.style.cssText = "position:absolute;inset:0;pointer-events:none;z-index:999;display:none;";
    lineEl = document.createElement("div");
    lineEl.style.cssText = "position:absolute;width:0;border-left:1.5px dashed rgba(228,235,244,0.85);pointer-events:none;";
    badgeEl = document.createElement("div");
    badgeEl.style.cssText = "position:absolute;background:rgba(14,24,40,0.94);border:1px solid rgba(255,174,69,0.6);color:#ffae45;font:600 11px/1.15 ui-monospace,SFMono-Regular,Menlo,monospace;padding:3px 6px;border-radius:4px;white-space:nowrap;box-shadow:0 2px 8px rgba(0,0,0,0.4);pointer-events:none;";
    overlayEl.appendChild(lineEl);
    overlayEl.appendChild(badgeEl);
    root.appendChild(overlayEl);
  };
  var renderOverlay = function (msg) {
    if (!msg) return;
    curTime = msg;
    var meta = readMeta();
    var times = meta && Array.isArray(meta.times) ? meta.times : [];
    if (times.length < 2) { if (overlayEl) overlayEl.style.display = "none"; return; }
    var box = measurePlot();
    if (!box) { if (overlayEl) overlayEl.style.display = "none"; return; }
    ensureOverlay();
    if (!overlayEl) return;
    var minT = times[0], maxT = times[times.length - 1];
    var step = Math.abs(times[1] - times[0]) || 3600e3;
    var ms = msg.ms;
    if (typeof ms !== "number" || ms < minT - step || ms > maxT + step) {
      overlayEl.style.display = "none";
      return;
    }
    var x;
    if (box.hourAxis && typeof msg.hourOfDay === "number") {
      x = box.hourAxis.x1 + (msg.hourOfDay - box.hourAxis.h1) * box.hourAxis.pxPerHour;
      x = Math.max(box.left, Math.min(box.left + box.width, x));
    } else {
      var clamped = Math.max(minT, Math.min(maxT, ms));
      x = box.left + ((clamped - minT) / Math.max(1, maxT - minT)) * box.width;
    }
    var frac = (x - box.left) / Math.max(1, box.width);
    overlayEl.style.display = "block";
    lineEl.style.left = x + "px";
    lineEl.style.top = box.top + "px";
    lineEl.style.height = box.height + "px";
    badgeEl.style.left = x + "px";
    badgeEl.style.top = (box.top + 4) + "px";
    badgeEl.style.transform = frac > 0.84 ? "translateX(-100%)" : frac < 0.16 ? "translateX(0)" : "translateX(-50%)";
    badgeEl.textContent = (msg.live ? "Now · " : "") + (msg.label || "");
  };

  var boundScrub = false;
  var setupTimeScrub = function () {
    if (boundScrub) return;
    var meta = readMeta();
    var times = meta && Array.isArray(meta.times) ? meta.times : [];
    var hoursOfDay = meta && Array.isArray(meta.hoursOfDay) ? meta.hoursOfDay : [];
    if (times.length < 2) return;
    boundScrub = true;
    var root = document.getElementById("root");
    if (!root) return;
    root.style.touchAction = "pan-y";
    var minT = times[0], maxT = times[times.length - 1];
    var pickAt = function (clientX, clientY) {
      var rr = root.getBoundingClientRect();
      var box = measurePlot();
      if (!box) return null;
      var rx = clientX - rr.left, ry = clientY - rr.top;
      if (rx < box.left - 8 || rx > box.left + box.width + 8 || ry < box.top - 24 || ry > box.top + box.height + 24) return null;
      if (box.hourAxis && hoursOfDay.length === times.length) {
        var wantH = box.hourAxis.h1 + (rx - box.hourAxis.x1) / box.hourAxis.pxPerHour;
        var bestH = times[0], bestHDist = Math.abs(hoursOfDay[0] - wantH);
        for (var hi = 1; hi < times.length; hi++) {
          var hd = Math.abs(hoursOfDay[hi] - wantH);
          if (hd < bestHDist) { bestHDist = hd; bestH = times[hi]; }
        }
        return bestH;
      }
      var frac = Math.max(0, Math.min(1, (rx - box.left) / Math.max(1, box.width)));
      var want = minT + frac * (maxT - minT);
      var best = times[0], bestDist = Math.abs(times[0] - want);
      for (var i = 1; i < times.length; i++) {
        var d = Math.abs(times[i] - want);
        if (d < bestDist) { bestDist = d; best = times[i]; }
      }
      return best;
    };
    var acc = 0, lastW = 0;
    window.addEventListener("wheel", function (e) {
      var scale = e.deltaMode === 1 ? 32 : e.deltaMode === 2 ? 240 : 1;
      var raw = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      var delta = raw * scale;
      if (!delta) return;
      e.preventDefault();
      e.stopPropagation();
      var now = Date.now();
      if (now - lastW > 180) acc = 0;
      lastW = now;
      acc += delta;
      if (Math.abs(acc) < 40) return;
      var dir = acc > 0 ? 1 : -1;
      acc = 0;
      post({ type: "timeStep", dir: dir });
    }, { passive: false });
    var dragging = false, lastSent = null;
    root.addEventListener("pointerdown", function (e) {
      if (e.button !== 0) return;
      if (e.target && e.target.closest && e.target.closest("button,a,input,select,textarea,[role=button],[role=slider]")) return;
      var t = pickAt(e.clientX, e.clientY);
      if (t === null) return;
      dragging = true;
      root.style.touchAction = "none";
      lastSent = t;
      post({ type: "time", value: t });
    });
    window.addEventListener("pointermove", function (e) {
      if (dragging) {
        var t = pickAt(e.clientX, e.clientY);
        if (t !== null && t !== lastSent) { lastSent = t; post({ type: "time", value: t }); }
      } else {
        root.style.cursor = pickAt(e.clientX, e.clientY) !== null ? "ew-resize" : "";
      }
    });
    var endDrag = function () { dragging = false; lastSent = null; root.style.touchAction = "pan-y"; };
    window.addEventListener("pointerup", endDrag);
    window.addEventListener("pointercancel", endDrag);
  };

  window.addEventListener("message", function (e) {
    if (e.source !== parent || !e.data || e.data.__host !== true) return;
    if (e.data.type === "highlight") {
      handlers.forEach(function (fn) { try { fn(e.data.value, e.data.kind); } catch (err) { window.__fail(err); } });
    } else if (e.data.type === "time") {
      renderOverlay(e.data);
      timeHandlers.forEach(function (fn) { try { fn(e.data); } catch (err) { window.__fail(err); } });
    }
  });
  var last = 0;
  window.__size = function () {
    var h = Math.ceil(document.documentElement.scrollHeight);
    if (Math.abs(h - last) > 2) { last = h; post({ type: "size", height: h }); }
    if (curTime) renderOverlay(curTime);
  };
  document.addEventListener("DOMContentLoaded", function () { new ResizeObserver(window.__size).observe(document.body); });
  window.__done = function () {
    setupTimeScrub();
    window.__size();
    post({ type: "ready" });
  };
})();`

async function sha256(text: string) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))
  return btoa(String.fromCharCode(...new Uint8Array(buf)))
}

export async function visualDoc(ev: VisualPayload, width: number, height: number, initialAt: number | null = null) {
  const libs = [...new Set([...(ev.libraries.includes("plot") ? ["d3"] : []), ...ev.libraries])]
  const urls = libs.map((l) => VISUAL_LIBS[l]).filter(Boolean)
  const times = extractVisualTimes(ev, {
    title: ev.title,
    refDay: initialAt ? nicosiaDayOf(initialAt) : undefined,
  })
  const hoursOfDay = times.map(nicosiaHourOf)
  const payload = {
    data: ev.data, order: ev.data_order, layers: ev.layers, colors: ev.colors, theme: VISUAL_THEME,
    height, width, times, hoursOfDay, initialTime: initialAt,
  }
  // JSON.parse reads it, so only "<" needs escaping (it could close the <script> element).
  const json = JSON.stringify(payload).replace(/</g, "\\u003c")
  // Keep the HTML parser inside the script element: `</script` would end it, `<!--` can confuse it.
  // (The regex avoids a literal "<!" + "--": in a classic script that starts an HTML-style comment.)
  const code = ev.code.replace(/<\/(script)/gi, "<\\/$1").replace(/<!(?=--)/g, "<\\!")
  const prelude = `window.__codeLine = LINE;
const __p = JSON.parse(document.getElementById("payload").textContent);
const root = document.getElementById("root");
const WIDTH = root.clientWidth || __p.width, HEIGHT = __p.height;
const DATA = __p.data, DATA_LIST = __p.order.map((k) => __p.data[k]), LAYERS = __p.layers;
const COLORS = __p.colors, THEME = __p.theme;
(async () => {
`
  const run0 = `${prelude}${code}\n})().then(window.__done, window.__fail);`
  const head = (csp: string) => `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<style>html,body{margin:0;padding:0;overflow-x:hidden;background:${VISUAL_THEME.background};color:${VISUAL_THEME.text};font:13px/1.4 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color-scheme:dark}#root{position:relative;width:100%;min-height:${height}px}svg{display:block;max-width:100%}</style>
<script>${VISUAL_BOOT}</script>
${urls.map((u) => `<script src="${u}"></script>`).join("\n")}
<script type="application/json" id="payload">${json}</script>
</head><body><div id="root"></div>
<script>`
  // The user's code starts on the line after the prelude's "(async () => {".
  const codeLine = (head("").split("\n").length - 1) + prelude.split("\n").length
  const run = run0.replace("window.__codeLine = LINE;", `window.__codeLine = ${codeLine};`)
  const csp = [
    "default-src 'none'",
    `script-src 'sha256-${await sha256(VISUAL_BOOT)}' 'sha256-${await sha256(run)}' ${urls.join(" ")}`,
    "style-src 'unsafe-inline'", "img-src data: blob:", "font-src data:", "connect-src 'none'",
    "form-action 'none'", "base-uri 'none'",
  ].join("; ")
  return `${head(csp)}${run}</script></body></html>`
}

export function isVisualPayload(ev: any): ev is VisualPayload {
  return typeof ev?.code === "string"
}
