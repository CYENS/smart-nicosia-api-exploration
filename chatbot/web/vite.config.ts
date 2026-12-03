import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig, type Plugin } from "vite"

// The microphone's endpointing (lib/voice/mic.ts) loads Silero's model, its audio worklet and the
// ONNX runtime by path, the first time the mic is used. They are served from the page's own
// origin under vad/ (no CDN): from node_modules in development, copied into the build otherwise.
const VAD_FILES: Record<string, string> = {
  "vad.worklet.bundle.min.js": "node_modules/@ricky0123/vad-web/dist/vad.worklet.bundle.min.js",
  "silero_vad_v5.onnx": "node_modules/@ricky0123/vad-web/dist/silero_vad_v5.onnx",
  "ort-wasm-simd-threaded.mjs": "node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.mjs",
  "ort-wasm-simd-threaded.wasm": "node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm",
}
const VAD_TYPES: Record<string, string> = { js: "text/javascript", mjs: "text/javascript", wasm: "application/wasm", onnx: "application/octet-stream" }

function vadAssets(): Plugin {
  const read = (name: string) => readFileSync(resolve(import.meta.dirname, VAD_FILES[name]))
  return {
    name: "vad-assets",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const name = /^\/vad\/([^?]+)/.exec(req.url ?? "")?.[1]
        if (!name || !(name in VAD_FILES)) return next()
        res.setHeader("Content-Type", VAD_TYPES[name.split(".").pop() ?? ""] ?? "application/octet-stream")
        res.end(read(name))
      })
    },
    generateBundle() {
      for (const name of Object.keys(VAD_FILES)) this.emitFile({ type: "asset", fileName: `vad/${name}`, source: read(name) })
    },
  }
}

// FastAPI serves the built page at / and its assets under /static (chatbot/static is committed,
// so `uv run chatbot` works without Node). In development, Vite proxies the API to a running
// chatbot: CHATBOT_URL, or the usual http://127.0.0.1:8000.
const backend = process.env.CHATBOT_URL ?? "http://127.0.0.1:8000"

export default defineConfig(({ command }) => ({
  base: command === "build" ? "/static/" : "/",
  plugins: [react(), tailwindcss(), vadAssets()],
  resolve: {
    alias: {
      "@": resolve(import.meta.dirname, "./src"),
    },
  },
  build: {
    outDir: resolve(import.meta.dirname, "../static"),
    emptyOutDir: true,
    chunkSizeWarningLimit: 2500, // MapLibre and Vega are big on their own
  },
  server: {
    port: 5180,
    proxy: { "/api": { target: backend, changeOrigin: true } },
  },
}))
