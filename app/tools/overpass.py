"""
OpenStreetMap Overpass query builder & search engine with:
- Multi-mirror failover (lz4, overpass-api.de, kumi.systems, mail.ru)
- Word-boundary tag matching across amenity, shop, tourism, healthcare, office, leisure, craft
- Area + Nominatim bounding-box fallback
- Rate limiting & TTL query cache
"""

import asyncio
import os
import re
import time
from typing import Any, Callable, Dict, List, Optional, Tuple

import httpx
from dotenv import load_dotenv

from app.core.http import get_http_client
from app.core.rate_limit import AsyncRateLimiter, LoopSafeSemaphore

load_dotenv()

HEADERS = {
    "User-Agent": os.getenv(
        "USER_AGENT",
        "OSMAgenticAI/2.0 (https://github.com/Ujjwal0207/Osm_Mini_Project)",
    ),
}

_DEFAULT_MIRRORS = [
    "https://lz4.overpass-api.de/api/interpreter",
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
]


def _get_mirrors() -> List[str]:
    custom = (os.getenv("OVERPASS_URL") or "").strip()
    if not custom:
        return list(_DEFAULT_MIRRORS)
    mirrors = [custom]
    for m in _DEFAULT_MIRRORS:
        if m not in mirrors:
            mirrors.append(m)
    return mirrors


# Map common query keywords to (osm_key, osm_value) pairs.
# Multiple pairs per keyword improve recall across OSM tagging conventions.
OSM_TAG_MAP: Dict[str, List[Tuple[str, str]]] = {
    "cafe": [("amenity", "cafe")],
    "cafes": [("amenity", "cafe")],
    "coffee": [("amenity", "cafe"), ("shop", "coffee")],
    "restaurant": [("amenity", "restaurant")],
    "restaurants": [("amenity", "restaurant")],
    "dentist": [("amenity", "dentist"), ("healthcare", "dentist")],
    "dentists": [("amenity", "dentist"), ("healthcare", "dentist")],
    "dental": [("amenity", "dentist"), ("healthcare", "dentist")],
    "clinic": [("amenity", "clinic"), ("healthcare", "clinic"), ("amenity", "doctors")],
    "clinics": [("amenity", "clinic"), ("healthcare", "clinic"), ("amenity", "doctors")],
    "doctor": [("amenity", "doctors"), ("healthcare", "doctor")],
    "doctors": [("amenity", "doctors"), ("healthcare", "doctor")],
    "hospital": [("amenity", "hospital"), ("healthcare", "hospital")],
    "hospitals": [("amenity", "hospital"), ("healthcare", "hospital")],
    "pharmacy": [("amenity", "pharmacy"), ("healthcare", "pharmacy")],
    "pharmacies": [("amenity", "pharmacy"), ("healthcare", "pharmacy")],
    "chemist": [("amenity", "pharmacy"), ("shop", "chemist")],
    "hotel": [("tourism", "hotel"), ("tourism", "guest_house")],
    "hotels": [("tourism", "hotel"), ("tourism", "guest_house")],
    "bakery": [("shop", "bakery")],
    "bakeries": [("shop", "bakery")],
    "supermarket": [("shop", "supermarket")],
    "supermarkets": [("shop", "supermarket")],
    "grocery": [("shop", "supermarket"), ("shop", "convenience"), ("shop", "greengrocer")],
    "salon": [("shop", "hairdresser"), ("shop", "beauty")],
    "salons": [("shop", "hairdresser"), ("shop", "beauty")],
    "barber": [("shop", "hairdresser")],
    "gym": [("leisure", "fitness_centre"), ("amenity", "gym")],
    "gyms": [("leisure", "fitness_centre"), ("amenity", "gym")],
    "fitness": [("leisure", "fitness_centre")],
    "bank": [("amenity", "bank")],
    "banks": [("amenity", "bank")],
    "atm": [("amenity", "atm")],
    "bar": [("amenity", "bar")],
    "bars": [("amenity", "bar")],
    "pub": [("amenity", "pub")],
    "pubs": [("amenity", "pub")],
    "school": [("amenity", "school")],
    "schools": [("amenity", "school")],
    "university": [("amenity", "university")],
    "college": [("amenity", "college"), ("amenity", "university")],
    "lawyer": [("office", "lawyer")],
    "lawyers": [("office", "lawyer")],
    "accountant": [("office", "accountant")],
    "real estate": [("office", "estate_agent")],
    "electronics": [("shop", "electronics"), ("shop", "mobile_phone")],
    "optician": [("shop", "optician")],
    "veterinary": [("amenity", "veterinary")],
    "vet": [("amenity", "veterinary")],
    "fuel": [("amenity", "fuel")],
    "petrol": [("amenity", "fuel")],
    "gas": [("amenity", "fuel")],
    "parking": [("amenity", "parking")],
    "shop": [("shop", "")],
    "store": [("shop", "")],
}

_OVERPASS_SEM = LoopSafeSemaphore(1)
_OVERPASS_LIMITER = AsyncRateLimiter(min_interval_s=1.0, jitter_s=0.2)
_query_cache: Dict[Tuple[str, int], Tuple[float, List[Dict[str, Any]]]] = {}
_CACHE_TTL_S = 900.0


def _escape_overpass_regex(text: str) -> str:
    """Escape characters with special meaning inside Overpass double-quoted regex strings."""
    escaped = re.escape(text.strip())
    return escaped.replace('"', r'\"')


def _match_tag_filters(subject: str) -> List[Tuple[str, str]]:
    """Word-boundary match subject words against OSM_TAG_MAP (prevents 'barber' -> 'bar')."""
    lower = subject.lower().strip()
    if "real estate" in lower:
        return OSM_TAG_MAP["real estate"]
    words = re.findall(r"[a-z0-9]+", lower)
    for word in words:
        if word in OSM_TAG_MAP:
            return OSM_TAG_MAP[word]
    return []


def _parse_query(query: str) -> Dict[str, Any]:
    """Parse query to extract OSM tag filters and target location."""
    clean = (query or "").strip()
    lower = clean.lower()

    for sep in (" in ", " near "):
        if sep in lower:
            idx = lower.index(sep)
            subject = clean[:idx].strip()
            location = clean[idx + len(sep) :].strip()
            return {
                "type": "area_search",
                "subject": subject,
                "tags": _match_tag_filters(subject),
                "location": location,
                "original": clean,
            }

    return {"type": "name_search", "query": clean, "tags": _match_tag_filters(clean)}


def _build_filter_clauses(
    tag_filters: List[Tuple[str, str]],
    scope: str,
    fallback_subject: str = "",
) -> str:
    """Build node/way/relation Overpass filter lines for a given area or bbox scope."""
    lines: List[str] = []
    if tag_filters:
        for key, val in tag_filters:
            pred = f'["{key}"="{val}"]' if val else f'["{key}"]'
            lines.append(f'  node{pred}{scope};')
            lines.append(f'  way{pred}{scope};')
            lines.append(f'  relation{pred}{scope};')
    elif fallback_subject:
        safe = _escape_overpass_regex(fallback_subject)
        lines.append(f'  node["name"~"{safe}", i]{scope};')
        lines.append(f'  way["name"~"{safe}", i]{scope};')
    return "\n".join(lines)


def _build_overpass_query(
    query: str,
    limit: int,
    bbox: Optional[Tuple[float, float, float, float]] = None,
) -> str:
    """Build Overpass QL query using area search, bbox search, or name fallback."""
    parsed = _parse_query(query)

    if parsed["type"] == "area_search":
        tag_filters = parsed["tags"]
        subject = parsed["subject"]

        if bbox is not None:
            south, west, north, east = bbox
            scope = f"({south:.6f},{west:.6f},{north:.6f},{east:.6f})"
            clauses = _build_filter_clauses(tag_filters, scope, subject)
            return f"[out:json][timeout:30];\n(\n{clauses}\n);\nout center {limit};"

        loc_safe = _escape_overpass_regex(parsed["location"])
        clauses = _build_filter_clauses(tag_filters, "(area.searchArea)", subject)
        return (
            "[out:json][timeout:45];\n"
            "(\n"
            f'  area["name"~"^{loc_safe}$", i]["admin_level"~"[2-9]"];\n'
            f'  area["name:en"~"^{loc_safe}$", i]["admin_level"~"[2-9]"];\n'
            f'  area["name"~"{loc_safe}", i]["place"~"city|town|suburb|district"];\n'
            ")->.searchArea;\n"
            "(\n"
            f"{clauses}\n"
            ");\n"
            f"out center {limit};"
        )

    safe = _escape_overpass_regex(query)
    return (
        "[out:json][timeout:35];\n"
        "(\n"
        f'  node["name"~"{safe}", i];\n'
        f'  way["name"~"{safe}", i];\n'
        f'  relation["name"~"{safe}", i];\n'
        ");\n"
        f"out center {limit};"
    )


def _extract_osm_category(tags: Dict[str, Any]) -> str:
    for key in ("healthcare", "amenity", "shop", "tourism", "office", "leisure", "craft"):
        val = tags.get(key)
        if isinstance(val, str) and val.strip():
            return val.replace("_", " ").strip().title()
    return ""


def _normalize_osm_elements(elements: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Attach source metadata and OSM place_id while preserving raw OSM keys."""
    normalized: List[Dict[str, Any]] = []
    for el in elements:
        if not isinstance(el, dict):
            continue
        tags = el.get("tags") or {}
        if not isinstance(tags, dict) or not str(tags.get("name") or "").strip():
            continue
        el_type = el.get("type", "node")
        el_id = el.get("id", "")
        item = dict(el)
        item["source"] = "osm"
        item["place_id"] = f"osm:{el_type}/{el_id}" if el_id else ""
        item["category"] = _extract_osm_category(tags)
        item["open_hours"] = str(tags.get("opening_hours") or "").strip()
        normalized.append(item)
    return normalized


async def _query_mirrors(
    ql_query: str,
    should_stop: Optional[Callable[[], bool]] = None,
) -> List[Dict[str, Any]]:
    """Execute Overpass QL across configured mirrors until one succeeds."""
    client = await get_http_client()
    mirrors = _get_mirrors()

    async with _OVERPASS_SEM:
        for idx, mirror in enumerate(mirrors):
            if should_stop and should_stop():
                return []
            await _OVERPASS_LIMITER.acquire()
            if should_stop and should_stop():
                return []
            try:
                resp = await client.post(
                    mirror,
                    data={"data": ql_query},
                    headers=HEADERS,
                    timeout=35.0,
                )
                if resp.status_code in (403, 429, 502, 503, 504):
                    print(f"⚠️ Overpass mirror {mirror} returned {resp.status_code}; trying next mirror...")
                    continue
                resp.raise_for_status()
                data = resp.json()
                if "error" in data:
                    print(f"⚠️ Overpass error from {mirror}: {data['error']}")
                    continue
                if "remark" in data and not data.get("elements"):
                    print(f"⚠️ Overpass remark from {mirror}: {data['remark']}")
                    continue
                return data.get("elements", []) or []
            except (httpx.TimeoutException, httpx.HTTPError, ValueError) as exc:
                print(f"❌ Overpass mirror {idx + 1}/{len(mirrors)} ({mirror}) failed: {exc}")
                continue
    return []


async def search(
    query: str,
    limit: int = 100,
    retries: int = 3,  # kept for signature compatibility
    bbox: Optional[Tuple[float, float, float, float]] = None,
    should_stop: Optional[Callable[[], bool]] = None,
) -> List[Dict[str, Any]]:
    """Search OSM via Overpass mirrors with area search + Nominatim bbox fallback."""
    clean_query = (query or "").strip()
    if not clean_query or (should_stop and should_stop()):
        return []

    cache_key = (clean_query.lower(), limit)
    cached = _query_cache.get(cache_key)
    if cached and (time.monotonic() - cached[0]) < _CACHE_TTL_S:
        print(f"⚡ Returning cached Overpass results for: {clean_query}")
        return cached[1]

    parsed = _parse_query(clean_query)
    # If Nominatim already resolved a bounding box, query the spatial index directly first
    # (10-50x faster than global area name regex scans on Overpass); fall back to area if needed.
    if bbox is None and parsed["type"] == "area_search":
        from app.tools.nominatim import geocode_location

        geo = await geocode_location(parsed["location"])
        if geo and geo.bbox is not None:
            bbox = geo.bbox

    if should_stop and should_stop():
        return []

    ql = _build_overpass_query(clean_query, limit, bbox=bbox)
    elements = await _query_mirrors(ql, should_stop=should_stop)

    if not elements and bbox is not None and parsed["type"] == "area_search" and not (should_stop and should_stop()):
        ql_area = _build_overpass_query(clean_query, limit, bbox=None)
        elements = await _query_mirrors(ql_area, should_stop=should_stop)

    normalized = _normalize_osm_elements(elements)
    if normalized:
        if len(_query_cache) >= 256:
            _query_cache.clear()
        _query_cache[cache_key] = (time.monotonic(), normalized)
    return normalized
