"""
Lead normalization and smart fast-path planner.

Skips slow/hallucination-prone LLM inference whenever structured Google Maps or
clean OpenStreetMap tags are already available, reserving Ollama only for messy
unstructured OSM tag payloads.
"""

import json
import re
from typing import Any, Dict, Optional

from app.agent.prompt import SYSTEM_PROMPT
from app.llm.ollama_client import call_llm

_PLACEHOLDER_VALUES = {"n/a", "na", "none", "null", "unknown", "-"}


def _clean_str(val: Any) -> str:
    if val is None:
        return ""
    s = str(val).strip()
    return "" if s.lower() in _PLACEHOLDER_VALUES else s


def _normalize_website(raw_url: str) -> str:
    url = _clean_str(raw_url)
    if not url:
        return ""
    if not url.startswith(("http://", "https://")):
        url = f"https://{url}"
    return url


def _safe_float(val: Any) -> Optional[float]:
    try:
        return float(val) if val is not None else None
    except (ValueError, TypeError):
        return None


def _safe_int(val: Any) -> Optional[int]:
    try:
        return int(val) if val is not None else None
    except (ValueError, TypeError):
        return None


def _extract_osm_address(tags: Dict[str, Any]) -> str:
    full = _clean_str(tags.get("addr:full"))
    if full:
        return full
    parts = [
        _clean_str(tags.get("addr:housenumber")),
        _clean_str(tags.get("addr:street")),
        _clean_str(tags.get("addr:suburb")),
        _clean_str(tags.get("addr:city")),
        _clean_str(tags.get("addr:state")),
        _clean_str(tags.get("addr:postcode")),
    ]
    return ", ".join(p for p in parts if p)


def _extract_osm_category(tags: Dict[str, Any]) -> str:
    for key in ("healthcare", "amenity", "shop", "tourism", "office", "leisure", "craft"):
        val = _clean_str(tags.get(key))
        if val:
            return val.replace("_", " ").title()
    return ""


def _is_clean_osm_lead(tags: Dict[str, Any], base_lead: Dict[str, Any]) -> bool:
    """True when OSM tags already provide structured fields without needing LLM parsing."""
    if not base_lead["name"]:
        return False
    has_address = bool(base_lead["address"])
    has_contact = bool(base_lead["phone"] or base_lead["website"] or base_lead["email"])
    has_unstructured = bool(tags.get("description") or tags.get("note"))
    return (has_address or has_contact) and not has_unstructured


def _parse_llm_json(raw_text: str) -> Optional[Dict[str, Any]]:
    cleaned = (raw_text or "").strip()
    if not cleaned:
        return None
    if cleaned.startswith("```"):
        lines = cleaned.splitlines()
        if lines and lines[0].startswith("```"):
            lines = lines[1:]
        if lines and lines[-1].strip() == "```":
            lines = lines[:-1]
        cleaned = "\n".join(lines).strip()
    try:
        parsed = json.loads(cleaned)
        return parsed if isinstance(parsed, dict) else None
    except json.JSONDecodeError:
        match = re.search(r"\{.*\}", cleaned, re.DOTALL)
        if not match:
            return None
        try:
            parsed = json.loads(match.group(0))
            return parsed if isinstance(parsed, dict) else None
        except json.JSONDecodeError:
            return None


async def enrich_lead(raw: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    """Normalize a candidate from Google Maps, OSM Overpass, or merged hybrid source."""
    if not isinstance(raw, dict):
        return None

    source = _clean_str(raw.get("source")) or "osm"

    # Fast-path for already-structured Google Maps or pre-merged Hybrid entries
    if source in ("google_maps", "hybrid") or ("rating" in raw and "tags" not in raw):
        name = _clean_str(raw.get("name"))
        if not name:
            return None
        return {
            "name": name,
            "address": _clean_str(raw.get("address")),
            "phone": _clean_str(raw.get("phone")),
            "website": _normalize_website(raw.get("website") or ""),
            "email": _clean_str(raw.get("email")),
            "category": _clean_str(raw.get("category")),
            "rating": _safe_float(raw.get("rating")),
            "review_count": _safe_int(raw.get("review_count")),
            "open_hours": _clean_str(raw.get("open_hours")),
            "lat": _safe_float(raw.get("lat")),
            "lon": _safe_float(raw.get("lon")),
            "source": source,
            "place_id": _clean_str(raw.get("place_id")),
        }

    tags = raw.get("tags") or {}
    if not isinstance(tags, dict):
        tags = {}

    center = raw.get("center") or {}
    lat = _safe_float(raw.get("lat") if raw.get("lat") is not None else center.get("lat"))
    lon = _safe_float(raw.get("lon") if raw.get("lon") is not None else center.get("lon"))

    name = _clean_str(tags.get("name") or raw.get("name"))
    if not name:
        return None

    phone = _clean_str(
        tags.get("phone")
        or tags.get("contact:phone")
        or tags.get("contact:mobile")
        or raw.get("phone")
    )
    website = _normalize_website(
        tags.get("website")
        or tags.get("contact:website")
        or tags.get("url")
        or raw.get("website")
        or ""
    )
    email = _clean_str(tags.get("email") or tags.get("contact:email") or raw.get("email"))
    address = _extract_osm_address(tags) or _clean_str(raw.get("address"))
    category = _clean_str(raw.get("category")) or _extract_osm_category(tags)
    open_hours = _clean_str(tags.get("opening_hours") or raw.get("open_hours"))

    base_lead: Dict[str, Any] = {
        "name": name,
        "address": address,
        "phone": phone,
        "website": website,
        "email": email,
        "category": category,
        "rating": _safe_float(raw.get("rating")),
        "review_count": _safe_int(raw.get("review_count")),
        "open_hours": open_hours,
        "lat": lat,
        "lon": lon,
        "source": source,
        "place_id": _clean_str(raw.get("place_id")),
    }

    if _is_clean_osm_lead(tags, base_lead):
        return base_lead

    # Optional LLM normalization only for unstructured OSM tags
    prompt = SYSTEM_PROMPT + "\nRAW DATA:\n" + json.dumps({"tags": tags}, ensure_ascii=False)
    llm_response = await call_llm(prompt)
    parsed = _parse_llm_json(llm_response)
    if parsed:
        # Respect LLM rejection of non-businesses only if name explicitly cleared
        if parsed.get("name") == "":
            return None
        for key in ("name", "address", "phone", "website", "email", "category"):
            val = _clean_str(parsed.get(key))
            # Never erase verified structured values; only fill missing fields or clean name/address
            if val and (not base_lead.get(key) or key in ("name", "address")):
                base_lead[key] = _normalize_website(val) if key == "website" else val

    return base_lead
