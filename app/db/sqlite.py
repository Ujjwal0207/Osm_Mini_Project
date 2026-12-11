import json
import os
import re
import sqlite3
import threading
import time
from datetime import datetime, timezone
from hashlib import sha256
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from dotenv import load_dotenv

from app.models.lead import compute_quality_score

load_dotenv()

DB_PATH = Path(os.getenv("DATABASE_PATH", "data/leads.db"))
WEBSITE_CACHE_TTL_S = int(os.getenv("WEBSITE_CACHE_TTL_S", str(7 * 24 * 3600)))

_write_lock = threading.Lock()
_initialized_path: Optional[Path] = None
_fts_enabled = False

_LEAD_COLUMNS = (
    "uuid, name, address, phone, website, email, lat, lon, query, created_at, "
    "category, rating, review_count, open_hours, source, place_id, quality_score, updated_at"
)


def _get_db_path() -> Path:
    return Path(os.getenv("DATABASE_PATH", str(DB_PATH)))


def _connect() -> sqlite3.Connection:
    db_path = _get_db_path()
    db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(db_path, timeout=15.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA busy_timeout=10000;")
    conn.execute("PRAGMA foreign_keys=ON;")
    return conn


def _ensure_initialized() -> None:
    if _initialized_path != _get_db_path():
        init_db()


def init_db() -> None:
    global _initialized_path, _fts_enabled
    with _write_lock:
        db_path = _get_db_path()
        with _connect() as conn:
            conn.execute("PRAGMA journal_mode=WAL;")
            conn.execute("PRAGMA synchronous=NORMAL;")
            conn.execute("PRAGMA temp_store=MEMORY;")
            conn.execute("PRAGMA cache_size=-16000;")

            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS leads (
                    uuid TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    address TEXT DEFAULT '',
                    phone TEXT DEFAULT '',
                    website TEXT DEFAULT '',
                    email TEXT DEFAULT '',
                    lat REAL,
                    lon REAL,
                    query TEXT DEFAULT '',
                    created_at TEXT NOT NULL,
                    category TEXT DEFAULT '',
                    rating REAL,
                    review_count INTEGER,
                    open_hours TEXT DEFAULT '',
                    source TEXT DEFAULT 'osm',
                    place_id TEXT DEFAULT '',
                    quality_score INTEGER DEFAULT 0,
                    updated_at TEXT DEFAULT ''
                )
                """
            )

            # Non-destructive automatic migration for existing databases
            existing_cols = {
                row["name"] for row in conn.execute("PRAGMA table_info(leads)").fetchall()
            }
            migrations = [
                ("lat", "REAL"),
                ("lon", "REAL"),
                ("category", "TEXT DEFAULT ''"),
                ("rating", "REAL"),
                ("review_count", "INTEGER"),
                ("open_hours", "TEXT DEFAULT ''"),
                ("source", "TEXT DEFAULT 'osm'"),
                ("place_id", "TEXT DEFAULT ''"),
                ("quality_score", "INTEGER DEFAULT 0"),
                ("updated_at", "TEXT DEFAULT ''"),
            ]
            for col_name, col_def in migrations:
                if col_name not in existing_cols:
                    conn.execute(f"ALTER TABLE leads ADD COLUMN {col_name} {col_def}")

            conn.execute("CREATE INDEX IF NOT EXISTS idx_leads_name ON leads(name)")
            conn.execute("CREATE INDEX IF NOT EXISTS idx_leads_query ON leads(query)")
            conn.execute("CREATE INDEX IF NOT EXISTS idx_leads_rating ON leads(rating DESC)")
            conn.execute("CREATE INDEX IF NOT EXISTS idx_leads_source ON leads(source)")
            conn.execute("CREATE INDEX IF NOT EXISTS idx_leads_created ON leads(created_at DESC)")
            conn.execute(
                "CREATE UNIQUE INDEX IF NOT EXISTS idx_leads_place_id "
                "ON leads(place_id) WHERE place_id != ''"
            )

            # Persistent scrape run audit table
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS scrape_runs (
                    run_id TEXT PRIMARY KEY,
                    query TEXT NOT NULL,
                    source TEXT NOT NULL,
                    status TEXT NOT NULL,
                    started_at TEXT NOT NULL,
                    finished_at TEXT DEFAULT '',
                    raw_fetched INTEGER DEFAULT 0,
                    leads_written INTEGER DEFAULT 0,
                    leads_updated INTEGER DEFAULT 0,
                    skipped_duplicates INTEGER DEFAULT 0,
                    external_enriched INTEGER DEFAULT 0,
                    errors INTEGER DEFAULT 0,
                    notes TEXT DEFAULT ''
                )
                """
            )
            conn.execute(
                "CREATE INDEX IF NOT EXISTS idx_runs_started ON scrape_runs(started_at DESC)"
            )

            # Persistent website scraping cache
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS website_cache (
                    url_hash TEXT PRIMARY KEY,
                    url TEXT NOT NULL,
                    emails_json TEXT NOT NULL,
                    phones_json TEXT NOT NULL,
                    rating REAL,
                    review_count INTEGER,
                    fetched_at INTEGER NOT NULL
                )
                """
            )

            # Persistent vector embeddings for semantic deduplication across restarts
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS lead_embeddings (
                    lead_uuid TEXT PRIMARY KEY,
                    text_key TEXT NOT NULL,
                    embedding BLOB NOT NULL,
                    created_at TEXT NOT NULL
                )
                """
            )

            # Backfill quality_score for legacy rows BEFORE creating FTS triggers
            legacy_rows = conn.execute(
                "SELECT uuid, name, address, phone, website, email, lat, lon, rating, category "
                "FROM leads WHERE quality_score IS NULL OR quality_score = 0"
            ).fetchall()
            for r in legacy_rows:
                q_score = compute_quality_score(
                    name=r["name"] or "",
                    address=r["address"] or "",
                    phone=r["phone"] or "",
                    website=r["website"] or "",
                    email=r["email"] or "",
                    lat=r["lat"],
                    lon=r["lon"],
                    rating=r["rating"],
                    category=r["category"] or "",
                )
                conn.execute(
                    "UPDATE leads SET quality_score = ? WHERE uuid = ?",
                    (q_score, r["uuid"]),
                )

            # FTS5 virtual table for instant full-text search
            try:
                fts_existed = (
                    conn.execute(
                        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='leads_fts'"
                    ).fetchone()
                    is not None
                )
                conn.execute(
                    """
                    CREATE VIRTUAL TABLE IF NOT EXISTS leads_fts USING fts5(
                        name,
                        address,
                        category,
                        query,
                        content='leads',
                        content_rowid='rowid'
                    )
                    """
                )
                conn.execute(
                    """
                    CREATE TRIGGER IF NOT EXISTS leads_ai AFTER INSERT ON leads BEGIN
                        INSERT INTO leads_fts(rowid, name, address, category, query)
                        VALUES (new.rowid, new.name, new.address, new.category, new.query);
                    END
                    """
                )
                conn.execute(
                    """
                    CREATE TRIGGER IF NOT EXISTS leads_ad AFTER DELETE ON leads BEGIN
                        INSERT INTO leads_fts(leads_fts, rowid, name, address, category, query)
                        VALUES ('delete', old.rowid, old.name, old.address, old.category, old.query);
                    END
                    """
                )
                conn.execute(
                    """
                    CREATE TRIGGER IF NOT EXISTS leads_au AFTER UPDATE OF name, address, category, query ON leads BEGIN
                        INSERT INTO leads_fts(leads_fts, rowid, name, address, category, query)
                        VALUES ('delete', old.rowid, old.name, old.address, old.category, old.query);
                        INSERT INTO leads_fts(rowid, name, address, category, query)
                        VALUES (new.rowid, new.name, new.address, new.category, new.query);
                    END
                    """
                )
                if not fts_existed:
                    conn.execute("INSERT INTO leads_fts(leads_fts) VALUES('rebuild')")
                _fts_enabled = True
            except sqlite3.OperationalError:
                _fts_enabled = False

        _initialized_path = db_path


def _pick_non_empty(new_val: str, old_val: str) -> str:
    n = (new_val or "").strip()
    o = (old_val or "").strip()
    return n if n else o


def _find_matching_lead(
    conn: sqlite3.Connection,
    *,
    place_id: str,
    name: str,
    lat: Optional[float],
    lon: Optional[float],
) -> Optional[sqlite3.Row]:
    if place_id:
        row = conn.execute(
            f"SELECT {_LEAD_COLUMNS} FROM leads WHERE place_id = ?",
            (place_id,),
        ).fetchone()
        if row is not None:
            return row

    clean_name = (name or "").strip().lower()
    if clean_name and lat is not None and lon is not None:
        row = conn.execute(
            f"SELECT {_LEAD_COLUMNS} FROM leads "
            "WHERE LOWER(TRIM(name)) = ? "
            "AND lat IS NOT NULL AND lon IS NOT NULL "
            "AND ABS(lat - ?) < 0.0008 AND ABS(lon - ?) < 0.0008 "
            "LIMIT 1",
            (clean_name, lat, lon),
        ).fetchone()
        if row is not None:
            return row
    return None


def upsert_lead(
    *,
    uuid: str,
    name: str,
    address: str = "",
    phone: str = "",
    website: str = "",
    email: str = "",
    lat: Optional[float] = None,
    lon: Optional[float] = None,
    query: str = "",
    created_at: Optional[str] = None,
    category: str = "",
    rating: Optional[float] = None,
    review_count: Optional[int] = None,
    open_hours: str = "",
    source: str = "osm",
    place_id: str = "",
    quality_score: Optional[int] = None,
    updated_at: Optional[str] = None,
) -> Tuple[str, Dict[str, Any]]:
    """
    Insert a new lead or merge missing enrichment fields into an existing matching record.

    Returns (action, lead_dict) where action is 'inserted', 'updated', or 'unchanged'.
    """
    _ensure_initialized()
    ts = created_at or datetime.now(timezone.utc).isoformat()
    now_ts = updated_at or ts
    clean_name = name.strip()

    with _write_lock:
        with _connect() as conn:
            existing = _find_matching_lead(
                conn,
                place_id=place_id.strip(),
                name=clean_name,
                lat=lat,
                lon=lon,
            )

            if existing is not None:
                merged_address = _pick_non_empty(existing["address"], address)
                merged_phone = _pick_non_empty(existing["phone"], phone)
                merged_website = _pick_non_empty(existing["website"], website)
                merged_email = _pick_non_empty(existing["email"], email)
                merged_category = _pick_non_empty(existing["category"], category)
                merged_hours = _pick_non_empty(existing["open_hours"], open_hours)
                merged_place_id = _pick_non_empty(existing["place_id"], place_id)
                merged_lat = existing["lat"] if existing["lat"] is not None else lat
                merged_lon = existing["lon"] if existing["lon"] is not None else lon
                merged_rating = rating if rating is not None else existing["rating"]
                merged_reviews = (
                    review_count
                    if (review_count is not None and (existing["review_count"] is None or review_count > existing["review_count"]))
                    else existing["review_count"]
                )
                old_source = (existing["source"] or "osm").strip()
                new_source = (source or "osm").strip()
                merged_source = "hybrid" if old_source != new_source else old_source

                new_score = compute_quality_score(
                    name=existing["name"],
                    address=merged_address,
                    phone=merged_phone,
                    website=merged_website,
                    email=merged_email,
                    lat=merged_lat,
                    lon=merged_lon,
                    rating=merged_rating,
                    category=merged_category,
                )

                changed = (
                    merged_address != (existing["address"] or "")
                    or merged_phone != (existing["phone"] or "")
                    or merged_website != (existing["website"] or "")
                    or merged_email != (existing["email"] or "")
                    or merged_category != (existing["category"] or "")
                    or merged_hours != (existing["open_hours"] or "")
                    or merged_rating != existing["rating"]
                    or merged_reviews != existing["review_count"]
                    or merged_source != old_source
                    or merged_place_id != (existing["place_id"] or "")
                )

                if not changed:
                    return "unchanged", dict(existing)

                conn.execute(
                    """
                    UPDATE leads
                    SET address = ?, phone = ?, website = ?, email = ?,
                        lat = ?, lon = ?, category = ?, rating = ?,
                        review_count = ?, open_hours = ?, source = ?,
                        place_id = ?, quality_score = ?, updated_at = ?
                    WHERE uuid = ?
                    """,
                    (
                        merged_address,
                        merged_phone,
                        merged_website,
                        merged_email,
                        merged_lat,
                        merged_lon,
                        merged_category,
                        merged_rating,
                        merged_reviews,
                        merged_hours,
                        merged_source,
                        merged_place_id,
                        new_score,
                        now_ts,
                        existing["uuid"],
                    ),
                )
                row = conn.execute(
                    f"SELECT {_LEAD_COLUMNS} FROM leads WHERE uuid = ?",
                    (existing["uuid"],),
                ).fetchone()
                return "updated", dict(row)

            q_score = (
                quality_score
                if quality_score and quality_score > 0
                else compute_quality_score(
                    name=clean_name,
                    address=address,
                    phone=phone,
                    website=website,
                    email=email,
                    lat=lat,
                    lon=lon,
                    rating=rating,
                    category=category,
                )
            )
            conn.execute(
                f"""
                INSERT INTO leads ({_LEAD_COLUMNS})
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    uuid,
                    clean_name,
                    address,
                    phone,
                    website,
                    email,
                    lat,
                    lon,
                    query,
                    ts,
                    category,
                    rating,
                    review_count,
                    open_hours,
                    source,
                    place_id.strip(),
                    q_score,
                    now_ts,
                ),
            )
            return "inserted", {
                "uuid": uuid,
                "name": clean_name,
                "address": address,
                "phone": phone,
                "website": website,
                "email": email,
                "lat": lat,
                "lon": lon,
                "query": query,
                "created_at": ts,
                "category": category,
                "rating": rating,
                "review_count": review_count,
                "open_hours": open_hours,
                "source": source,
                "place_id": place_id.strip(),
                "quality_score": q_score,
                "updated_at": now_ts,
            }


def insert_lead(**kwargs: Any) -> Dict[str, Any]:
    """Backward-compatible wrapper around upsert_lead returning the stored row dict."""
    _, row = upsert_lead(**kwargs)
    return row


def get_all_leads(
    *,
    q: str = "",
    min_rating: Optional[float] = None,
    source: str = "",
    has_phone: bool = False,
    has_email: bool = False,
    limit: Optional[int] = None,
) -> List[Dict[str, Any]]:
    _ensure_initialized()

    where_clauses: List[str] = []
    params: List[Any] = []
    from_sql = "leads l"

    clean_q = (q or "").strip()
    use_fts = False
    if clean_q:
        if _fts_enabled:
            tokens = re.findall(r"[A-Za-z0-9_]+", clean_q)
            if tokens:
                fts_expr = " AND ".join(f'"{t}"*' for t in tokens)
                from_sql = "leads l JOIN leads_fts f ON f.rowid = l.rowid"
                where_clauses.append("leads_fts MATCH ?")
                params.append(fts_expr)
                use_fts = True
        if not use_fts:
            like = f"%{clean_q.lower()}%"
            where_clauses.append(
                "(LOWER(l.name) LIKE ? OR LOWER(l.address) LIKE ? "
                "OR LOWER(l.category) LIKE ? OR LOWER(l.query) LIKE ?)"
            )
            params.extend([like, like, like, like])

    if min_rating is not None:
        where_clauses.append("l.rating IS NOT NULL AND l.rating >= ?")
        params.append(float(min_rating))

    if source:
        where_clauses.append("LOWER(l.source) = ?")
        params.append(source.strip().lower())

    if has_phone:
        where_clauses.append("TRIM(COALESCE(l.phone, '')) != ''")

    if has_email:
        where_clauses.append("TRIM(COALESCE(l.email, '')) != ''")

    where_sql = f"WHERE {' AND '.join(where_clauses)}" if where_clauses else ""
    limit_sql = "LIMIT ?" if limit and limit > 0 else ""
    if limit_sql:
        params.append(int(limit))

    cols = ", ".join(f"l.{c.strip()}" for c in _LEAD_COLUMNS.split(","))
    sql = f"SELECT {cols} FROM {from_sql} {where_sql} ORDER BY l.created_at DESC {limit_sql}"

    with _connect() as conn:
        try:
            rows = conn.execute(sql, params).fetchall()
        except sqlite3.OperationalError:
            # Safe fallback to LIKE if FTS syntax rejects unusual characters
            like = f"%{clean_q.lower()}%"
            rows = conn.execute(
                f"SELECT {_LEAD_COLUMNS} FROM leads "
                "WHERE LOWER(name) LIKE ? OR LOWER(address) LIKE ? "
                "OR LOWER(category) LIKE ? OR LOWER(query) LIKE ? "
                "ORDER BY created_at DESC",
                (like, like, like, like),
            ).fetchall()
    return [dict(row) for row in rows]


def count_leads() -> int:
    _ensure_initialized()
    with _connect() as conn:
        row = conn.execute("SELECT COUNT(*) AS c FROM leads").fetchone()
    return int(row["c"]) if row else 0


def _url_hash(url: str) -> str:
    return sha256(url.strip().lower().encode("utf-8")).hexdigest()


def get_cached_website(url: str) -> Optional[Dict[str, Any]]:
    _ensure_initialized()
    h = _url_hash(url)
    cutoff = int(time.time()) - WEBSITE_CACHE_TTL_S
    with _connect() as conn:
        row = conn.execute(
            "SELECT emails_json, phones_json, rating, review_count, fetched_at "
            "FROM website_cache WHERE url_hash = ? AND fetched_at >= ?",
            (h, cutoff),
        ).fetchone()
    if row is None:
        return None
    try:
        return {
            "emails": json.loads(row["emails_json"]),
            "phones": json.loads(row["phones_json"]),
            "rating": row["rating"],
            "review_count": row["review_count"],
        }
    except Exception:
        return None


def save_cached_website(url: str, data: Dict[str, Any]) -> None:
    _ensure_initialized()
    h = _url_hash(url)
    with _write_lock:
        with _connect() as conn:
            conn.execute(
                """
                INSERT INTO website_cache (url_hash, url, emails_json, phones_json, rating, review_count, fetched_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(url_hash) DO UPDATE SET
                    emails_json = excluded.emails_json,
                    phones_json = excluded.phones_json,
                    rating = excluded.rating,
                    review_count = excluded.review_count,
                    fetched_at = excluded.fetched_at
                """,
                (
                    h,
                    url,
                    json.dumps(data.get("emails") or []),
                    json.dumps(data.get("phones") or []),
                    data.get("rating"),
                    data.get("review_count"),
                    int(time.time()),
                ),
            )


def load_all_embeddings() -> List[Tuple[str, str, bytes]]:
    _ensure_initialized()
    with _connect() as conn:
        rows = conn.execute(
            "SELECT lead_uuid, text_key, embedding FROM lead_embeddings"
        ).fetchall()
    return [(r["lead_uuid"], r["text_key"], r["embedding"]) for r in rows]


def save_lead_embedding(lead_uuid: str, text_key: str, vec_bytes: bytes) -> None:
    _ensure_initialized()
    now_iso = datetime.now(timezone.utc).isoformat()
    with _write_lock:
        with _connect() as conn:
            conn.execute(
                """
                INSERT INTO lead_embeddings (lead_uuid, text_key, embedding, created_at)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(lead_uuid) DO UPDATE SET
                    text_key = excluded.text_key,
                    embedding = excluded.embedding
                """,
                (lead_uuid, text_key, vec_bytes, now_iso),
            )


def get_leads_missing_embeddings() -> List[Tuple[str, str, str]]:
    _ensure_initialized()
    with _connect() as conn:
        rows = conn.execute(
            "SELECT l.uuid, l.name, l.address FROM leads l "
            "LEFT JOIN lead_embeddings e ON e.lead_uuid = l.uuid "
            "WHERE e.lead_uuid IS NULL"
        ).fetchall()
    return [(r["uuid"], r["name"] or "", r["address"] or "") for r in rows]


def record_run_start(run_id: str, query: str, source: str) -> None:
    _ensure_initialized()
    now_iso = datetime.now(timezone.utc).isoformat()
    with _write_lock:
        with _connect() as conn:
            conn.execute(
                """
                INSERT INTO scrape_runs (run_id, query, source, status, started_at)
                VALUES (?, ?, ?, 'running', ?)
                """,
                (run_id, query, source, now_iso),
            )


def record_run_finish(
    run_id: str,
    *,
    status: str,
    raw_fetched: int,
    leads_written: int,
    leads_updated: int,
    skipped_duplicates: int,
    external_enriched: int,
    errors: int,
    notes: str = "",
) -> None:
    _ensure_initialized()
    now_iso = datetime.now(timezone.utc).isoformat()
    with _write_lock:
        with _connect() as conn:
            conn.execute(
                """
                UPDATE scrape_runs
                SET status = ?, finished_at = ?, raw_fetched = ?,
                    leads_written = ?, leads_updated = ?, skipped_duplicates = ?,
                    external_enriched = ?, errors = ?, notes = ?
                WHERE run_id = ?
                """,
                (
                    status,
                    now_iso,
                    raw_fetched,
                    leads_written,
                    leads_updated,
                    skipped_duplicates,
                    external_enriched,
                    errors,
                    notes,
                    run_id,
                ),
            )


def get_recent_runs(limit: int = 20) -> List[Dict[str, Any]]:
    _ensure_initialized()
    with _connect() as conn:
        rows = conn.execute(
            "SELECT * FROM scrape_runs ORDER BY started_at DESC LIMIT ?",
            (int(limit),),
        ).fetchall()
    return [dict(r) for r in rows]
