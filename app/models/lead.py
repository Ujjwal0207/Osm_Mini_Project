from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Optional


def _sanitize_sheet_cell(value: Any) -> Any:
    """
    Prevent Spreadsheet Formula Injection (CSV injection).
    If a string starts with '=', '+', '-', '@', '\t', or '\r', prefix with a single quote.
    """
    if isinstance(value, str):
        val = value.strip()
        if val and val[0] in ("=", "+", "-", "@", "\t", "\r"):
            return f"'{val}"
        return val
    return value


def compute_quality_score(
    *,
    name: str,
    address: str,
    phone: str,
    website: str,
    email: str,
    lat: Optional[float],
    lon: Optional[float],
    rating: Optional[float],
    category: str,
) -> int:
    """Deterministic 0-100 lead completeness and contactability score."""
    score = 0
    if (name or "").strip() and len(name.strip()) > 2:
        score += 20
    if (address or "").strip():
        score += 15
    if (phone or "").strip():
        score += 20
    if (website or "").strip():
        score += 15
    if (email or "").strip():
        score += 15
    if lat is not None and lon is not None:
        score += 10
    if rating is not None or (category or "").strip():
        score += 5
    return min(100, score)


@dataclass
class Lead:
    uuid: str
    name: str
    address: str = ""
    phone: str = ""
    website: str = ""
    email: str = ""
    lat: Optional[float] = None
    lon: Optional[float] = None
    query: str = ""
    created_at: Optional[str] = field(
        default_factory=lambda: datetime.now(timezone.utc).isoformat()
    )
    category: str = ""
    rating: Optional[float] = None
    review_count: Optional[int] = None
    open_hours: str = ""
    source: str = "osm"
    place_id: str = ""
    quality_score: int = 0
    updated_at: Optional[str] = None

    def __post_init__(self) -> None:
        now_iso = datetime.now(timezone.utc).isoformat()
        if not self.created_at:
            self.created_at = now_iso
        if not self.updated_at:
            self.updated_at = self.created_at
        if self.quality_score == 0:
            self.quality_score = compute_quality_score(
                name=self.name,
                address=self.address,
                phone=self.phone,
                website=self.website,
                email=self.email,
                lat=self.lat,
                lon=self.lon,
                rating=self.rating,
                category=self.category,
            )

    def to_row(self) -> list:
        """Row format for Google Sheets export with formula injection sanitization."""
        return [
            _sanitize_sheet_cell(self.uuid),
            _sanitize_sheet_cell(self.name),
            _sanitize_sheet_cell(self.category),
            _sanitize_sheet_cell(self.address),
            _sanitize_sheet_cell(self.phone),
            _sanitize_sheet_cell(self.website),
            _sanitize_sheet_cell(self.email),
            self.rating if self.rating is not None else "",
            self.review_count if self.review_count is not None else "",
            _sanitize_sheet_cell(self.open_hours),
            self.lat if self.lat is not None else "",
            self.lon if self.lon is not None else "",
            _sanitize_sheet_cell(self.source),
            _sanitize_sheet_cell(self.query),
            self.quality_score,
            _sanitize_sheet_cell(self.created_at or ""),
        ]

    def to_dict(self) -> dict:
        return {
            "uuid": self.uuid,
            "name": self.name,
            "address": self.address,
            "phone": self.phone,
            "website": self.website,
            "email": self.email,
            "lat": self.lat,
            "lon": self.lon,
            "query": self.query,
            "created_at": self.created_at,
            "category": self.category,
            "rating": self.rating,
            "review_count": self.review_count,
            "open_hours": self.open_hours,
            "source": self.source,
            "place_id": self.place_id,
            "quality_score": self.quality_score,
            "updated_at": self.updated_at,
        }
