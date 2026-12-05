"""What the collector's forecast_grids job runs (collector/jobs.py): every dataset's newest run
read into the cubes on disk, when one has landed.

The poll of each dataset's static/meta.json goes through the collector's own client, so it shows
in the job's calls on the admin page like every other request; the range reads of a run that has
landed go through the bucket reader, a few thousand small requests that would drown the call
history.
"""

from __future__ import annotations

import logging
from datetime import datetime

from chatbot.fields.service import Fields

log = logging.getLogger(__name__)


def meta_url(base: str, dataset: str) -> str:
    return f"{base.rstrip('/')}/data/{dataset}/static/meta.json"


def refresh_all(client, cfg, now: datetime) -> list[dict]:
    """Each dataset in turn: poll its meta.json and read a new run. Never raises: a dataset that
    failed says so in its result (status "failed", with the error)."""
    from collector.http import ApiError

    from chatbot.fields.service import make_bucket
    from chatbot.settings import Settings

    settings = Settings(user_agent=cfg.user_agent)
    base = cfg.forecast_grids_url
    fields = Fields(settings, background=False,
                    bucket_factory=lambda: make_bucket(settings.user_agent, base),
                    now=lambda: now.timestamp())
    out = []
    for ds in fields.datasets:
        if ds.fetcher != "bucket":  # the Department's WRF has its own job (refresh_dom below)
            continue

        def poll(d, url=meta_url(base, ds.id)):
            return client.get_public_json(url, "meta.json")
        try:
            result = fields.refresh(ds.id, meta_fetch=poll)
        except ApiError as e:  # refresh keeps its own failures; this is a guard
            result = {"dataset": ds.id, "status": "failed", "error": str(e)}
        out.append(result)
    return out


def refresh_dom(client, cfg, now: datetime, model: str = "dom_wrf") -> dict:
    """The collector's dom_wrf job (collector/jobs.py): the Department of Meteorology's four WRF
    files asked for through the collector's own client, conditionally, so the calls show on the
    admin page; a new run is drawn for the map (chatbot/fields/dom_wrf.py). Never raises: a
    failure says so in the result (status "failed", with the error)."""
    from chatbot.fields import dom_wrf
    from chatbot.settings import Settings

    def fetch(url: str, headers: dict[str, str]) -> dom_wrf.Response:
        status, got, body = client.get_file(url, url.rsplit("/", 1)[-1], headers)
        return dom_wrf.Response(status, got, body)

    settings = Settings(user_agent=cfg.user_agent)
    fields = Fields(settings, background=False, now=lambda: now.timestamp(), dom_fetch=fetch,
                    dom_url=cfg.dom_wrf_url)
    try:
        return fields.refresh(model, force=False)
    except Exception as e:  # noqa: BLE001 - refresh keeps its own failures; this is a guard
        log.warning("Cyprus Met WRF: %s", e)
        return {"dataset": model, "status": "failed", "error": str(e)}
