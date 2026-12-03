"""Hot snapshot backup for the collector's DuckDB store and admin controls."""

from __future__ import annotations

import argparse
import shutil
from pathlib import Path

from collector import db
from collector.config import load_config
from collector.controls import FILE_NAME as CONTROLS_FILE_NAME


def _quote_sql_path(path: Path) -> str:
    return path.as_posix().replace("'", "''")


def snapshot_db(db_path: Path, dest_db: Path, *, include_controls: bool = True) -> dict:
    """Create a consistent DuckDB copy via CHECKPOINT + COPY FROM DATABASE."""
    db_path = Path(db_path)
    dest_db = Path(dest_db)
    if not db_path.exists():
        raise FileNotFoundError(f"source database does not exist: {db_path}")

    dest_db.parent.mkdir(parents=True, exist_ok=True)
    with db.session(db_path) as con:
        cat = con.execute("SELECT current_database()").fetchone()[0]
        cat_escaped = str(cat).replace('"', '""')
        con.execute("CHECKPOINT")
        con.execute(f"ATTACH '{_quote_sql_path(dest_db)}' AS snap")
        try:
            con.execute(f'COPY FROM DATABASE "{cat_escaped}" TO snap')
        finally:
            con.execute("DETACH snap")

    controls_copied = False
    if include_controls:
        src_controls = db_path.with_name(CONTROLS_FILE_NAME)
        if src_controls.is_file():
            shutil.copy2(src_controls, dest_db.with_name(CONTROLS_FILE_NAME))
            controls_copied = True

    return {
        "db": str(dest_db),
        "size_bytes": dest_db.stat().st_size,
        "controls": controls_copied,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m collector.backup", description="Hot snapshot DuckDB backup.")
    parser.add_argument("dest", help="Destination DuckDB file path.")
    parser.add_argument("--db", help="Source DuckDB file path (defaults to COLLECTOR_DB / collector.toml).")
    args = parser.parse_args(argv)

    cfg = load_config()
    src = Path(args.db) if args.db else cfg.db_path
    info = snapshot_db(src, Path(args.dest))
    print(f"snapshot ok: {info['db']} ({info['size_bytes']} bytes, controls={info['controls']})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
