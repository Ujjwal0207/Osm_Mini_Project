"""
Google Maps Fast-Mode HTTP scraper inspired by gosom/google-maps-scraper.

Uses Google Maps public search JSON payload (`tbm=map`) without headless
browsers, with strict rate limiting, circuit-breaking, and grid-cell fallback
to gather ratings, review counts, phone numbers, websites, and hours.
"""

import asyncio
import json
import math
import os
import re
import time
from typing import Any, Callable, Dict, List, Optional, Tuple
from urllib.parse import parse_qs, urlparse

import httpx
from dotenv import load_dotenv

from app.core.http import get_http_client
from app.core.rate_limit import AsyncRateLimiter, CircuitBreaker, LoopSafeSemaphore
from app.tools.nominatim import GeoLocation, geocode_location

load_dotenv()

GMAPS_SEARCH_URL = "https://maps.google.com/search"
GMAPS_USER_AGENT = os.getenv(
    "GMAPS_USER_AGENT",
    (
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
        "AppleWebKit/537.36 (KHTML, like Gecko) "
        "Chrome/124.0.0.0 Safari/537.36"
    ),
)

_GMAPS_SEM = LoopSafeSemaphore(1)
_GMAPS_LIMITER = AsyncRateLimiter(
    min_interval_s=float(os.getenv("GMAPS_MIN_INTERVAL_S", "0.9")),
    jitter_s=0.35,
)
_GMAPS_CIRCUIT = CircuitBreaker(failure_threshold=2, recovery_seconds=120.0)
_GMAPS_CACHE: Dict[Tuple[str, int], Tuple[float, Dict[str, Any]]] = {}
_CACHE_TTL_S = 900.0
_BATCH_SIZE = 20


def _safe_get(arr: Any, *indices: int, default: Any = None) -> Any:
    """Safely traverse nested lists using positional indices (gosom getNthElementAndCast)."""
    cur = arr
    for idx in indices:
        if not isinstance(cur, list) or idx < 0 or idx >= len(cur):
            return default
        cur = cur[idx]
        if cur is None:
            return default
    return cur


def normalize_google_url(raw_url: str) -> str:
    """Extract target URL from Google redirect links like '/url?q=https://...'."""
    url = (raw_url or "").strip()
    if not url:
        return ""
    if url.startswith("/url?"):
        parsed = urlparse("https://www.google.com" + url)
        target = parse_qs(parsed.query).get("q", [""])[0]
        if target:
            url = target
    elif url.startswith("/"):
        return ""
    if url and not url.startswith(("http://", "https://")):
        url = f"https://{url}"
    return url


def _format_open_hours(darray: list) -> str:
    """Extract compact opening-hours summary from Google Maps business array."""
    items = _safe_get(darray, 34, 1, default=[])
    if not isinstance(items, list) or not items:
        return ""
    parts: List[str] = []
    for item in items:
        if not isinstance(item, list):
            continue
        day = _safe_get(item, 0, default="")
        if not isinstance(day, str) or not day:
            continue
        slots = _safe_get(item, 3, default=[])
        times: List[str] = []
        if isinstance(slots, list) and slots:
            for slot in slots:
                t = _safe_get(slot, 0, default="")
                if isinstance(t, str) and t:
                    times.append(t)
        else:
            legacy = _safe_get(item, 1, default=[])
            if isinstance(legacy, list):
                times = [str(t) for t in legacy if isinstance(t, str) and t]
        if times:
            parts.append(f"{day[:3]}: {', '.join(times)}")
    return "; ".join(parts)


def _clean_phone(raw_phone: Any) -> str:
    if not isinstance(raw_phone, str):
        return ""
    cleaned = re.sub(r"\s+", " ", raw_phone).strip()
    return cleaned


def _build_pb(lat: float, lon: float, zoom: float, offset: int) -> str:
    return (
        f"!4m12!1m3!1d3826.902183192154!2d{lon:.4f}!3d{lat:.4f}"
        f"!2m3!1f0!2f0!3f0!3m2!1i600!2i800!4f{zoom:.1f}!7i20!8i{offset}"
        "!10b1!12m22!1m3!18b1!30b1!34e1!2m3!5m1!6e2!20e3!4b0!10b1!12b1!13b1!16b1"
        "!17m1!3e1!20m3!5e2!6b1!14b1!46m1!1b0!96b1!19m4!2m3!1i360!2i120!4i8"
    )


def parse_search_results(raw_text: str) -> List[Dict[str, Any]]:
    """Parse Google Maps `tbm=map` response payload into normalized lead dicts."""
    if not raw_text:
        return []
    # Google prefixes responses with `)]}'\n`.
    if raw_text.startswith(")]}'"):
        parts = raw_text.split("\n", 1)
        if len(parts) < 2:
            return []
        raw_text = parts[1]

    data = json.loads(raw_text)
    if not isinstance(data, list) or not data:
        return []

    container = data[0] if isinstance(data[0], list) else None
    if not container or len(container) < 2 or not isinstance(container[1], list):
        return []

    items = container[1]
    if len(items) < 2:
        return []

    parsed: List[Dict[str, Any]] = []
    for item in items[1:]:
        if not isinstance(item, list):
            continue
        business = _safe_get(item, 14)
        if not isinstance(business, list):
            continue

        title = _safe_get(business, 11, default="")
        if not isinstance(title, str) or not title.strip():
            continue

        status = _safe_get(business, 203, 1, 4, 0, default="")
        if not status:
            status = _safe_get(business, 88, 0, default="")
        if isinstance(status, str) and "permanently closed" in status.lower():
            continue

        raw_cats = _safe_get(business, 13, default=[])
        categories = [str(c).strip() for c in raw_cats if isinstance(c, str) and c.strip()] if isinstance(raw_cats, list) else []
        category = categories[0] if categories else ""

        full_addr = _safe_get(business, 2, default=[])
        address = ""
        if isinstance(full_addr, list) and full_addr:
            address = ", ".join(str(part).strip() for part in full_addr if part is not None and str(part).strip())
        if not address:
            raw_addr = _safe_get(business, 18, default="")
            if isinstance(raw_addr, str):
                address = raw_addr.removeprefix(title + ",").strip()

        raw_rating = _safe_get(business, 4, 7)
        rating: Optional[float] = None
        if isinstance(raw_rating, (int, float)) and 0 < float(raw_rating) <= 5.0:
            rating = round(float(raw_rating), 2)

        raw_reviews = _safe_get(business, 4, 8)
        review_count: Optional[int] = None
        if isinstance(raw_reviews, (int, float)) and int(raw_reviews) >= 0:
            review_count = int(raw_reviews)

        lat = _safe_get(business, 9, 2)
        lon = _safe_get(business, 9, 3)
        lat_val = float(lat) if isinstance(lat, (int, float)) and math.isfinite(float(lat)) else None
        lon_val = float(lon) if isinstance(lon, (int, float)) and math.isfinite(float(lon)) else None

        phone = _clean_phone(_safe_get(business, 178, 0, 0, default=""))
        website = normalize_google_url(_safe_get(business, 7, 0, default=""))
        data_id = str(_safe_get(business, 10, default="") or "")
        place_id = str(_safe_get(business, 78, default="") or "") or data_id

        parsed.append(
            {
                "name": title.strip(),
                "address": address,
                "phone": phone,
                "website": website,
                "email": "",
                "category": category,
                "categories": categories,
                "rating": rating,
                "review_count": review_count,
                "open_hours": _format_open_hours(business),
                "lat": lat_val,
                "lon": lon_val,
                "place_id": f"gmaps:{place_id}" if place_id else "",
                "source": "google_maps",
                "tags": {
                    "name": title.strip(),
                    "category": category,
                    "phone": phone,
                    "website": website,
                    "rating": rating,
                    "review_count": review_count,
                },
            }
        )

    return parsed


def _generate_search_points(geo: Optional[GeoLocation], target_limit: int) -> List[Tuple[float, float, float]]:
    """Generate center + optional 2x2 city sub-grid points (inspired by gosom/grid) for higher volume."""
    if geo is None:
        return [(20.5937, 78.9629, 5.0)]

    points: List[Tuple[float, float, float]] = [(geo.lat, geo.lon, 14.0)]
    if target_limit > 80 and geo.bbox is not None:
        south, west, north, east = geo.bbox
        # Cap span to reasonable urban box (~0.4 deg) to avoid huge rural sweeps
        lat_span = min(north - south, 0.35)
        lon_span = min(east - west, 0.35)
        if lat_span > 0.04 and lon_span > 0.04:
            lat_off = lat_span * 0.25
            lon_off = lon_span * 0.25
            points.extend(
                [
                    (geo.lat + lat_off, geo.lon + lon_off, 14.5),
                    (geo.lat + lat_off, geo.lon - lon_off, 14.5),
                    (geo.lat - lat_off, geo.lon + lon_off, 14.5),
                    (geo.lat - lat_off, geo.lon - lon_off, 14.5),
                ]
            )
    return points


def _extract_location_hint(query: str) -> Optional[str]:
    lower = query.lower()
    for sep in (" in ", " near "):
        if sep in lower:
            idx = lower.index(sep)
            loc = query[idx + len(sep) :].strip()
            if loc:
                return loc
    return None


async def search_google_maps(
    query: str,
    limit: int = 60,
    geo: Optional[GeoLocation] = None,
    should_stop: Optional[Callable[[], bool]] = None,
) -> Dict[str, Any]:
    """
    Search businesses via Google Maps fast-mode HTTP endpoint.

    Returns dict: {"results": [...], "status": "ok"|"rate_limited"|"blocked"|"error"|"circuit_open"}
    """
    clean_query = (query or "").strip()
    if not clean_query:
        return {"results": [], "status": "empty_query"}

    cache_key = (clean_query.lower(), limit)
    cached = _GMAPS_CACHE.get(cache_key)
    if cached and (time.monotonic() - cached[0]) < _CACHE_TTL_S:
        return cached[1]

    if await _GMAPS_CIRCUIT.is_open():
        print("⚠️ Google Maps circuit open; skipping to protect against rate limits.")
        return {"results": [], "status": "circuit_open"}

    if geo is None:
        loc_hint = _extract_location_hint(clean_query)
        if loc_hint:
            geo = await geocode_location(loc_hint)

    points = _generate_search_points(geo, limit)
    max_pages_per_point = max(1, min(5, math.ceil(limit / _BATCH_SIZE)))
    if len(points) > 1:
        # With grid cells, 2 pages per cell yields up to ~160-200 unique leads smoothly.
        max_pages_per_point = 2

    client = await get_http_client()
    headers = {
        "User-Agent": GMAPS_USER_AGENT,
        "Accept": "*/*",
        "Accept-Language": "en-US,en;q=0.9",
    }

    collected: List[Dict[str, Any]] = []
    seen_keys = set()
    status = "ok"

    async with _GMAPS_SEM:
        for pt_lat, pt_lon, zoom in points:
            if len(collected) >= limit or status != "ok":
                break
            if should_stop and should_stop():
                status = "stopped"
                break

            for page in range(max_pages_per_point):
                if len(collected) >= limit:
                    break
                if should_stop and should_stop():
                    status = "stopped"
                    break

                await _GMAPS_LIMITER.acquire()
                if should_stop and should_stop():
                    status = "stopped"
                    break

                params = {
                    "tbm": "map",
                    "authuser": "0",
                    "hl": "en",
                    "q": clean_query,
                    "pb": _build_pb(pt_lat, pt_lon, zoom, page * _BATCH_SIZE),
                }

                try:
                    resp = None
                    for attempt in range(2):
                        resp = await client.get(
                            GMAPS_SEARCH_URL,
                            params=params,
                            headers=headers,
                            timeout=12.0,
                            follow_redirects=False,
                        )
                        if resp.status_code in (400, 500, 502, 503) and attempt == 0:
                            if should_stop and should_stop():
                                break
                            await asyncio.sleep(1.0)
                            continue
                        break

                    if should_stop and should_stop():
                        status = "stopped"
                        break

                    if resp is None:
                        status = "error"
                        break

                    if resp.status_code in (301, 302, 303, 307, 308):
                        loc = resp.headers.get("location", "")
                        print(f"⚠️ Google Maps redirected ({resp.status_code} -> {loc[:80]}); falling back cleanly.")
                        status = "blocked"
                        await _GMAPS_CIRCUIT.record_failure()
                        break

                    if resp.status_code == 429:
                        print("🐢 Google Maps rate-limited (429); tripping circuit and falling back.")
                        status = "rate_limited"
                        await _GMAPS_CIRCUIT.record_failure()
                        break

                    if resp.status_code != 200:
                        print(f"⚠️ Google Maps returned HTTP {resp.status_code}")
                        status = f"http_{resp.status_code}"
                        await _GMAPS_CIRCUIT.record_failure()
                        break

                    text = resp.text.lstrip()
                    if not text.startswith(")]}'"):
                        print("⚠️ Google Maps returned non-JSON/consent page; falling back cleanly.")
                        status = "blocked"
                        await _GMAPS_CIRCUIT.record_failure()
                        break

                    await _GMAPS_CIRCUIT.record_success()
                    batch = parse_search_results(text)
                    if not batch:
                        break

                    new_in_batch = 0
                    for entry in batch:
                        ident = entry.get("place_id") or f"{entry['name'].lower()}|{round(entry.get('lat') or 0, 4)}|{round(entry.get('lon') or 0, 4)}"
                        if ident in seen_keys:
                            continue
                        seen_keys.add(ident)
                        collected.append(entry)
                        new_in_batch += 1
                        if len(collected) >= limit:
                            break

                    if len(batch) < _BATCH_SIZE or new_in_batch == 0:
                        break

                except (httpx.TimeoutException, httpx.HTTPError, json.JSONDecodeError) as exc:
                    print(f"❌ Google Maps fetch error on page {page}: {exc}")
                    status = "error"
                    await _GMAPS_CIRCUIT.record_failure()
                    break

    payload = {"results": collected[:limit], "status": status}
    if collected:
        if len(_GMAPS_CACHE) >= 256:
            _GMAPS_CACHE.clear()
        _GMAPS_CACHE[cache_key] = (time.monotonic(), payload)
    return payload
