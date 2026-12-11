import asyncio
import difflib
import os
import time
import traceback
import uuid
from typing import Any, Dict, List, Optional, Tuple

from app.agent.planner import enrich_lead
from app.core.rate_limit import LoopSafeLock
from app.db.sqlite import (
    _connect,
    _ensure_initialized,
    _find_matching_lead,
    record_run_finish,
    record_run_start,
    upsert_lead,
)
from app.memory.vector_store import is_duplicate, record_embedding
from app.models.lead import Lead
from app.services.sheets import (
    enqueue_sheet_row,
    flush_and_sort_sheets,
    get_sheets_stats,
    sheets_export_enabled,
    start_sheets_run,
)
from app.tools.gmaps_scraper import search_google_maps
from app.tools.nominatim import GeoLocation, geocode_location
from app.tools.overpass import search as search_overpass
from app.tools.scraper import enrich_from_website

AGENT_STATS: Dict[str, Any] = {
    "status": "idle",
    "stop_requested": False,
    "run_id": None,
    "source": "hybrid",
    "last_query": None,
    "started_at": None,
    "finished_at": None,
    "pages_processed": 0,
    "gmaps_count": 0,
    "osm_count": 0,
    "leads_written": 0,
    "leads_updated": 0,
    "skipped_duplicates": 0,
    "external_enriched": 0,
    "errors": 0,
    "gmaps_status": "idle",
    "overpass_status": "idle",
    "last_error": None,
}

_RUN_LOCK = LoopSafeLock()
_PERSIST_LOCK = LoopSafeLock()
_CANCEL_EVENT: Optional[asyncio.Event] = None
_DEFAULT_SOURCE = os.getenv("SCRAPE_SOURCE", "hybrid").strip().lower()
_LEAD_TIMEOUT_S = 45.0
_WEBSITE_TIMEOUT_S = 18.0


def is_agent_running() -> bool:
    return _RUN_LOCK.locked() or AGENT_STATS.get("status") in ("running", "stopping")


def is_stop_requested() -> bool:
    return bool(AGENT_STATS.get("stop_requested")) or (
        _CANCEL_EVENT is not None and _CANCEL_EVENT.is_set()
    )


def request_stop() -> bool:
    """
    Request graceful cancellation of new lead discovery/enrichment while allowing
    any already-generated leads in the Google Sheets queue to finish inserting & sorting.
    """
    if not is_agent_running():
        return False
    AGENT_STATS["stop_requested"] = True
    if AGENT_STATS.get("status") == "running":
        AGENT_STATS["status"] = "stopping"
    if _CANCEL_EVENT is not None:
        _CANCEL_EVENT.set()
    print("🛑 Stop requested — halting new leads and draining/sorting Google Sheets...")
    return True


def get_agent_stats_snapshot() -> Dict[str, Any]:
    snapshot = dict(AGENT_STATS)
    snapshot.update(get_sheets_stats())
    return snapshot


def _extract_location(query: str) -> Optional[str]:
    lower = (query or "").lower()
    for sep in (" in ", " near "):
        if sep in lower:
            idx = lower.index(sep)
            loc = query[idx + len(sep) :].strip()
            if loc:
                return loc
    return None


def _raw_coords(raw: Dict[str, Any]) -> Tuple[Optional[float], Optional[float]]:
    center = raw.get("center") or {}
    lat = raw.get("lat") if raw.get("lat") is not None else center.get("lat")
    lon = raw.get("lon") if raw.get("lon") is not None else center.get("lon")
    try:
        return (float(lat), float(lon)) if lat is not None and lon is not None else (None, None)
    except (TypeError, ValueError):
        return None, None


def _raw_name(raw: Dict[str, Any]) -> str:
    tags = raw.get("tags") or {}
    return str(raw.get("name") or tags.get("name") or "").strip()


def _merge_candidate_sources(
    gmaps_results: List[Dict[str, Any]],
    osm_results: List[Dict[str, Any]],
) -> List[Dict[str, Any]]:
    """
    Merge Google Maps and OpenStreetMap candidates before enrichment so overlapping
    businesses combine ratings/phones (Google) + emails/tags (OSM) in a single record.
    """
    if not gmaps_results:
        return list(osm_results)
    if not osm_results:
        return list(gmaps_results)

    merged: List[Dict[str, Any]] = [dict(g) for g in gmaps_results]
    extra_osm: List[Dict[str, Any]] = []

    for osm in osm_results:
        o_name = _raw_name(osm).lower()
        o_lat, o_lon = _raw_coords(osm)
        o_tags = osm.get("tags") or {}
        if not o_name:
            continue

        matched_gm: Optional[Dict[str, Any]] = None
        for gm in merged:
            g_name = _raw_name(gm).lower()
            g_lat, g_lon = _raw_coords(gm)

            close_geo = (
                o_lat is not None
                and o_lon is not None
                and g_lat is not None
                and g_lon is not None
                and abs(o_lat - g_lat) < 0.0015
                and abs(o_lon - g_lon) < 0.0015
            )
            name_sim = difflib.SequenceMatcher(None, o_name, g_name).ratio()
            if (close_geo and name_sim >= 0.65) or (name_sim >= 0.90):
                matched_gm = gm
                break

        if matched_gm is not None:
            o_email = str(o_tags.get("email") or o_tags.get("contact:email") or "").strip()
            o_phone = str(o_tags.get("phone") or o_tags.get("contact:phone") or "").strip()
            o_web = str(o_tags.get("website") or o_tags.get("contact:website") or "").strip()
            o_hours = str(o_tags.get("opening_hours") or osm.get("open_hours") or "").strip()

            if not matched_gm.get("email") and o_email:
                matched_gm["email"] = o_email
            if not matched_gm.get("phone") and o_phone:
                matched_gm["phone"] = o_phone
            if not matched_gm.get("website") and o_web:
                matched_gm["website"] = o_web
            if not matched_gm.get("open_hours") and o_hours:
                matched_gm["open_hours"] = o_hours
            matched_gm["source"] = "hybrid"
        else:
            extra_osm.append(osm)

    return merged + extra_osm


def _check_existing_match_sync(place_id: str, name: str, lat: Optional[float], lon: Optional[float]) -> bool:
    _ensure_initialized()
    with _connect() as conn:
        return (
            _find_matching_lead(
                conn,
                place_id=place_id,
                name=name,
                lat=lat,
                lon=lon,
            )
            is not None
        )


async def _process_lead_with_dedup(idx: int, raw: Dict[str, Any], query: str) -> None:
    if is_stop_requested():
        return

    enriched = await enrich_lead(raw)
    if not enriched or not (enriched.get("name") or "").strip() or is_stop_requested():
        return

    website = (enriched.get("website") or "").strip()
    if website and not website.startswith(("http://", "https://")):
        website = f"https://{website}"
    enriched["website"] = website

    need_email = not (enriched.get("email") or "").strip()
    need_phone = not (enriched.get("phone") or "").strip()
    need_rating = enriched.get("rating") is None

    if website and (need_email or need_phone or need_rating) and not is_stop_requested():
        try:
            web_info = await asyncio.wait_for(
                enrich_from_website(
                    website,
                    need_email=need_email,
                    need_phone=need_phone,
                    need_rating=need_rating,
                ),
                timeout=_WEBSITE_TIMEOUT_S,
            )
            did_enrich = False
            if need_email and web_info.get("emails"):
                enriched["email"] = web_info["emails"][0]
                did_enrich = True
            if need_phone and web_info.get("phones"):
                enriched["phone"] = web_info["phones"][0]
                did_enrich = True
            if need_rating and web_info.get("rating") is not None:
                enriched["rating"] = web_info["rating"]
                if web_info.get("review_count") is not None:
                    enriched["review_count"] = web_info["review_count"]
                did_enrich = True
            if did_enrich:
                AGENT_STATS["external_enriched"] += 1
        except asyncio.TimeoutError:
            print(f"⏱️ Website scrape timed out for {website}")
        except Exception as scrape_err:
            print(f"⚠️ Website scrape error for {website}: {scrape_err}")

    if is_stop_requested():
        return

    place_id = (enriched.get("place_id") or "").strip()
    lead_id = str(uuid.uuid4())
    lead = Lead(
        uuid=lead_id,
        name=(enriched.get("name") or "").strip(),
        address=(enriched.get("address") or "").strip(),
        phone=(enriched.get("phone") or "").strip(),
        website=(enriched.get("website") or "").strip(),
        email=(enriched.get("email") or "").strip(),
        lat=enriched.get("lat"),
        lon=enriched.get("lon"),
        query=query,
        category=(enriched.get("category") or "").strip(),
        rating=enriched.get("rating"),
        review_count=enriched.get("review_count"),
        open_hours=(enriched.get("open_hours") or "").strip(),
        source=(enriched.get("source") or "osm").strip(),
        place_id=place_id,
    )

    # Serialize dedup check + SQLite upsert + vector recording to eliminate concurrent insert races
    async with _PERSIST_LOCK:
        if is_stop_requested():
            return

        has_exact_match = await asyncio.to_thread(
            _check_existing_match_sync, place_id, lead.name, lead.lat, lead.lon
        )
        if not has_exact_match:
            is_dup = await asyncio.to_thread(is_duplicate, enriched)
            if is_dup:
                AGENT_STATS["skipped_duplicates"] += 1
                return

        action, saved_row = await asyncio.to_thread(upsert_lead, **lead.to_dict())
        if action == "updated":
            AGENT_STATS["leads_updated"] += 1
            print(f"  🔄 Enriched existing lead: {saved_row['name']}")
            return
        if action == "unchanged":
            AGENT_STATS["skipped_duplicates"] += 1
            return

        await asyncio.to_thread(record_embedding, enriched, saved_row["uuid"])
        AGENT_STATS["leads_written"] += 1
        print(
            f"  ✅ Saved #{AGENT_STATS['leads_written']} [{lead.source}]: {lead.name} | "
            f"⭐ {lead.rating if lead.rating is not None else '—'} | "
            f"📞 {lead.phone or '—'} | ✉️ {lead.email or '—'}"
        )

    # Non-blocking enqueue to Google Sheets background worker (inserts + sorts by rating)
    if sheets_export_enabled():
        enqueue_sheet_row(lead.to_row())


async def process_lead(idx: int, raw: Dict[str, Any], query: str, sem: asyncio.Semaphore) -> None:
    if is_stop_requested():
        return
    async with sem:
        if is_stop_requested():
            return
        try:
            await asyncio.wait_for(
                _process_lead_with_dedup(idx, raw, query),
                timeout=_LEAD_TIMEOUT_S,
            )
        except asyncio.TimeoutError:
            if not is_stop_requested():
                print(f"⏱️ Lead {idx + 1} timed out after {_LEAD_TIMEOUT_S}s")
                AGENT_STATS["errors"] += 1
        except Exception as lead_err:
            if not is_stop_requested():
                print(f"❌ Error processing lead {idx + 1}: {lead_err}")
                AGENT_STATS["errors"] += 1


async def run_agent(
    query: str,
    source: Optional[str] = None,
    limit: int = 80,
) -> None:
    global AGENT_STATS, _CANCEL_EVENT

    chosen_source = (source or _DEFAULT_SOURCE or "hybrid").strip().lower()
    if chosen_source not in {"hybrid", "gmaps", "osm"}:
        chosen_source = "hybrid"

    limit = max(1, min(int(limit), 200))
    run_id = str(uuid.uuid4())

    async with _RUN_LOCK:
        _CANCEL_EVENT = asyncio.Event()
        AGENT_STATS.update(
            {
                "status": "running",
                "stop_requested": False,
                "run_id": run_id,
                "source": chosen_source,
                "last_query": query,
                "started_at": time.time(),
                "finished_at": None,
                "pages_processed": 0,
                "gmaps_count": 0,
                "osm_count": 0,
                "leads_written": 0,
                "leads_updated": 0,
                "skipped_duplicates": 0,
                "external_enriched": 0,
                "errors": 0,
                "gmaps_status": "idle",
                "overpass_status": "idle",
                "last_error": None,
            }
        )
        start_sheets_run()
        await asyncio.to_thread(record_run_start, run_id, query, chosen_source)

        raw_count = 0
        final_status = "done"
        notes = ""

        try:
            print(f"🔍 Starting discovery [{chosen_source}] for: {query} (limit={limit})")
            loc_hint = _extract_location(query)
            geo: Optional[GeoLocation] = (
                await geocode_location(loc_hint) if (loc_hint and not is_stop_requested()) else None
            )

            gmaps_results: List[Dict[str, Any]] = []
            osm_results: List[Dict[str, Any]] = []

            if not is_stop_requested():
                if chosen_source == "hybrid":
                    gm_res, osm_res = await asyncio.gather(
                        search_google_maps(query, limit=limit, geo=geo, should_stop=is_stop_requested),
                        search_overpass(
                            query,
                            limit=limit,
                            bbox=geo.bbox if geo else None,
                            should_stop=is_stop_requested,
                        ),
                        return_exceptions=True,
                    )
                    if isinstance(gm_res, Exception):
                        AGENT_STATS["gmaps_status"] = "error"
                        AGENT_STATS["errors"] += 1
                    else:
                        gmaps_results = gm_res.get("results", [])
                        AGENT_STATS["gmaps_status"] = gm_res.get("status", "ok")

                    if isinstance(osm_res, Exception):
                        AGENT_STATS["overpass_status"] = "error"
                        AGENT_STATS["errors"] += 1
                    else:
                        osm_results = osm_res
                        AGENT_STATS["overpass_status"] = "ok" if osm_results else "empty"

                elif chosen_source == "gmaps":
                    gm_res = await search_google_maps(
                        query, limit=limit, geo=geo, should_stop=is_stop_requested
                    )
                    gmaps_results = gm_res.get("results", [])
                    AGENT_STATS["gmaps_status"] = gm_res.get("status", "ok")
                    AGENT_STATS["overpass_status"] = "skipped"
                else:
                    osm_results = await search_overpass(
                        query,
                        limit=limit,
                        bbox=geo.bbox if geo else None,
                        should_stop=is_stop_requested,
                    )
                    AGENT_STATS["gmaps_status"] = "skipped"
                    AGENT_STATS["overpass_status"] = "ok" if osm_results else "empty"

            AGENT_STATS["gmaps_count"] = len(gmaps_results)
            AGENT_STATS["osm_count"] = len(osm_results)

            candidates = _merge_candidate_sources(gmaps_results, osm_results)[:limit]
            raw_count = len(candidates)
            print(
                f"📊 Sources returned gmaps={len(gmaps_results)} ({AGENT_STATS['gmaps_status']}), "
                f"osm={len(osm_results)} ({AGENT_STATS['overpass_status']}) -> merged={raw_count}"
            )

            if candidates and not is_stop_requested():
                sem = asyncio.Semaphore(max(1, int(os.getenv("LEAD_CONCURRENCY", "10"))))
                tasks = [
                    process_lead(idx, raw, query, sem)
                    for idx, raw in enumerate(candidates)
                ]
                await asyncio.gather(*tasks)

            # Drain & sort all leads already written up to this point (normal completion OR user Stop)
            if sheets_export_enabled():
                if is_stop_requested():
                    AGENT_STATS["status"] = "stopping"
                drained = await asyncio.to_thread(flush_and_sort_sheets, 120.0)
                if not drained:
                    print("⚠️ Google Sheets drain timed out after 120s")

            if is_stop_requested():
                final_status = "stopped"
                AGENT_STATS["status"] = "stopped"
            else:
                AGENT_STATS["pages_processed"] = 1
                final_status = "done"
                AGENT_STATS["status"] = "done"

            notes = (
                f"gmaps={len(gmaps_results)}({AGENT_STATS['gmaps_status']}), "
                f"osm={len(osm_results)}, status={final_status}"
            )
            print(
                f"✅ Run {final_status}: written={AGENT_STATS['leads_written']}, "
                f"updated={AGENT_STATS['leads_updated']}, "
                f"skipped={AGENT_STATS['skipped_duplicates']}, "
                f"web_enriched={AGENT_STATS['external_enriched']}"
            )
        except Exception as exc:
            final_status = "error"
            AGENT_STATS["errors"] += 1
            AGENT_STATS["status"] = "error"
            AGENT_STATS["last_error"] = str(exc)
            notes = str(exc)
            print(f"❌ AGENT ERROR: {exc}")
            print(traceback.format_exc())
        finally:
            AGENT_STATS["finished_at"] = time.time()
            _CANCEL_EVENT = None
            await asyncio.to_thread(
                record_run_finish,
                run_id,
                status=final_status,
                raw_fetched=raw_count,
                leads_written=AGENT_STATS["leads_written"],
                leads_updated=AGENT_STATS["leads_updated"],
                skipped_duplicates=AGENT_STATS["skipped_duplicates"],
                external_enriched=AGENT_STATS["external_enriched"],
                errors=AGENT_STATS["errors"],
                notes=notes,
            )
