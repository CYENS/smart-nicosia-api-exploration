# Nicosia digital twin chatbot (multi-stage Node + Python build).
# Built by compose.yaml or .github/workflows/deploy.yml; see deploy/README.md.

FROM --platform=$BUILDPLATFORM node:24-slim AS web
WORKDIR /web
COPY chatbot/web/package.json chatbot/web/package-lock.json ./
RUN npm ci
COPY chatbot/web ./
RUN npx vite build --outDir /out --emptyOutDir

FROM ghcr.io/astral-sh/uv:python3.13-bookworm-slim
ARG CHATBOT_COMMIT=""

WORKDIR /app
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy PYTHONUNBUFFERED=1 CHATBOT_COMMIT=${CHATBOT_COMMIT}

# Dependencies first, so code changes don't reinstall them.
COPY pyproject.toml uv.lock .python-version README.md ./
RUN uv sync --frozen --no-dev --no-install-project

COPY smart_nicosia_api.py ./
COPY collector ./collector
COPY chatbot ./chatbot
COPY deploy/entrypoint.sh ./deploy/entrypoint.sh
COPY --from=web /out ./chatbot/static
COPY data/camera_locations.csv data/eoa_registers_seed.json data/cyprus_places.json data/webcams_cyprus.json ./data/
COPY data/forecast_static ./data/forecast_static
RUN uv sync --frozen --no-dev && chmod +x /app/deploy/entrypoint.sh

# Fixed UID/GID 1000 owns caches and the twin's memory (DuckDB + collector_controls.json).
RUN groupadd --system --gid 1000 chatbot \
    && useradd --system --uid 1000 --gid 1000 --home-dir /app --shell /usr/sbin/nologin chatbot \
    && mkdir -p data/chatbot_cache data/memory \
    && chown -R 1000:1000 data/chatbot_cache data/memory
USER chatbot
VOLUME /app/data/chatbot_cache /app/data/memory
ENV COLLECTOR_DB=/app/data/memory/smart_nicosia.duckdb

# Listen on all interfaces inside the container; only Caddy can reach it.
ENV CHATBOT_HOST=0.0.0.0 CHATBOT_PORT=8000
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD ["/app/.venv/bin/python", "-c", "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/healthz', timeout=3)"]
CMD ["/app/deploy/entrypoint.sh"]
