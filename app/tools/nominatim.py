"""
Nominatim geocoding client + backward-compatible `search` re-export.
"""

import os
import time
from dataclasses import dataclass
from typing import Dict, Optional, Tuple

import httpx
from dotenv import load_dotenv

from app.core.http import get_http_client
from app.core.rate_limit import AsyncRateLimiter

load_dotenv()

NOMINATIM_URL = os.getenv(
    "NOMINATIM_URL",
    "https://nominatim.openstreetmap.org/search",
)
USER_AGENT = os.getenv(
    "USER_AGENT",
    "OSMAgenticAI/2.0 (https://github.com/Ujjwal0207/Osm_Mini_Project)",
)

# Nominatim policy: max 1 request/second with an identifying User-Agent.
_nominatim_limiter = AsyncRateLimiter(min_interval_s=1.05, jitter_s=0.1)
_geo_cache: Dict[str, Tuple[float, "GeoLocation"]] = {}
_GEO_CACHE_TTL_S = 3600.0


@dataclass
class GeoLocation:
    query: str
    display_name: str
    lat: float
    lon: float
    bbox: Optional[Tuple[float, float, float, float]] = None  # (min_lat, min_lon, max_lat, max_lon)


async def geocode_location(location: str) -> Optional[GeoLocation]:
    """Resolve a city/area string into (lat, lon, bbox) via Nominatim with TTL caching."""
    clean = (location or "").strip()
    if not clean:
        return None

    key = clean.lower()
    cached = _geo_cache.get(key)
    if cached and (time.monotonic() - cached[0]) < _GEO_CACHE_TTL_S:
        return cached[1]

    await _nominatim_limiter.acquire()
    client = await get_http_client()
    params = {
        "q": clean,
        "format": "jsonv2",
        "limit": 1,
        "addressdetails": 0,
    }
    headers = {"User-Agent": USER_AGENT, "Accept-Language": "en"}

    try:
        resp = await client.get(
            NOMINATIM_URL,
            params=params,
            headers=headers,
            timeout=10.0,
        )
        resp.raise_for_status()
        items = resp.json()
        if not isinstance(items, list) or not items:
            return None

        top = items[0]
        lat = float(top["lat"])
        lon = float(top["lon"])
        bbox = None
        raw_box = top.get("boundingbox")
        # Nominatim boundingbox order: [south_lat, north_lat, west_lon, east_lon]
        if isinstance(raw_box, list) and len(raw_box) == 4:
            try:
                south, north, west, east = (float(x) for x in raw_box)
                if south < north and west < east:
                    bbox = (south, west, north, east)
            except (TypeError, ValueError):
                bbox = None

        geo = GeoLocation(
            query=clean,
            display_name=str(top.get("display_name") or clean),
            lat=lat,
            lon=lon,
            bbox=bbox,
        )
        if len(_geo_cache) >= 512:
            _geo_cache.clear()
        _geo_cache[key] = (time.monotonic(), geo)
        return geo
    except (httpx.HTTPError, ValueError, KeyError, TypeError) as exc:
        print(f"⚠️ Nominatim geocode failed for '{clean}': {exc}")
        return None


# Backward-compat shim for code that imports `search` from `app.tools.nominatim`.
from app.tools.overpass import search  # noqa: E402, F401
