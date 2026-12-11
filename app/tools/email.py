"""
Contact and structured metadata extraction helpers inspired by gosom/google-maps-scraper.

Extracts and validates:
- Emails (mailto: links, JSON-LD, and filtered regex rejecting @2x image assets & telemetry domains)
- Phone numbers (tel: links, JSON-LD, and validated text patterns)
- Ratings & review counts from Schema.org JSON-LD when available on business websites
"""

import json
import re
from typing import Any, List, Optional, Tuple
from urllib.parse import unquote

from bs4 import BeautifulSoup

_EMAIL_RE = re.compile(r"\b[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,24}\b")
_TEL_PREFIX_RE = re.compile(r"^tel:", re.IGNORECASE)
_MAILTO_PREFIX_RE = re.compile(r"^mailto:", re.IGNORECASE)

# Contextual text regex for phone numbers (avoids dates, prices, pixel dimensions)
_PHONE_CONTEXT_RE = re.compile(
    r"(?:phone|tel|telephone|call|mobile|mob|whatsapp|helpline|contact|office)"
    r"[\s:.\-\/]*(\+?\d[\d\s().\-]{6,18}\d)",
    re.IGNORECASE,
)
_PHONE_INTL_RE = re.compile(r"(?<!\d)(\+\d{1,3}[\s.\-]?\(?\d{2,5}\)?[\s.\-]?\d{3,5}[\s.\-]?\d{3,5})(?!\d)")
_PHONE_IN_LOCAL_RE = re.compile(r"(?<!\d)(0\d{2,4}[\s.\-]?\d{6,8}|[6-9]\d{4}[\s.\-]?\d{5})(?!\d)")

_INVALID_EMAIL_EXTENSIONS = (
    ".png", ".jpg", ".jpeg", ".gif", ".svg", ".webp", ".avif",
    ".jfif", ".bmp", ".ico", ".tif", ".tiff", ".heic", ".heif",
    ".css", ".js", ".mjs", ".json", ".xml", ".html", ".htm",
    ".pdf", ".doc", ".docx", ".zip", ".rar",
    ".mp4", ".webm", ".mp3", ".woff", ".woff2", ".ttf", ".eot",
)

_JUNK_EMAIL_DOMAINS = (
    "sentry.io",
    "wixpress.com",
    "vk-portal.net",
    "exceptions.doctolib.fr",
    "example.com",
    "example.org",
    "example.net",
    "domain.com",
    "yourdomain.com",
    "email.com",
    "test.com",
    "w3.org",
    "schema.org",
    "wordpress.org",
    "googleapis.com",
    "googleusercontent.com",
)

_LOW_PRIORITY_PREFIXES = ("noreply@", "no-reply@", "donotreply@", "mailer-daemon@", "privacy@")


def clean_email(raw: str) -> Optional[str]:
    """Normalize and validate an email candidate; return None if unusable."""
    if not isinstance(raw, str):
        return None
    email = unquote(raw).strip().strip("\"'<>.,;:()[]{}").lower()
    if any(ord(ch) < 32 or ord(ch) == 127 for ch in email):
        return None
    if len(email) < 5 or len(email) > 254 or email.count("@") != 1:
        return None

    local, domain = email.split("@", 1)
    if not local or not domain or "." not in domain:
        return None
    if local.startswith(".") or local.endswith(".") or ".." in local or ".." in domain:
        return None
    if any(email.endswith(ext) for ext in _INVALID_EMAIL_EXTENSIONS):
        return None

    for junk in _JUNK_EMAIL_DOMAINS:
        if domain == junk or domain.endswith("." + junk):
            return None

    if not _EMAIL_RE.fullmatch(email):
        return None
    return email


def extract_all_emails(text: str) -> List[str]:
    """Extract all valid, deduplicated emails from plain text, preferring non-noreply addresses."""
    if not text:
        return []
    seen = set()
    primary: List[str] = []
    secondary: List[str] = []
    for match in _EMAIL_RE.findall(text):
        cleaned = clean_email(match)
        if not cleaned or cleaned in seen:
            continue
        seen.add(cleaned)
        if cleaned.startswith(_LOW_PRIORITY_PREFIXES):
            secondary.append(cleaned)
        else:
            primary.append(cleaned)
    return primary + secondary


def extract(text: str) -> str:
    """Backward-compatible helper returning the best email found or 'N/A'."""
    emails = extract_all_emails(text)
    return emails[0] if emails else "N/A"


def clean_phone(raw: str) -> Optional[str]:
    """Validate and format a phone candidate; return None if likely noise."""
    if not isinstance(raw, str):
        return None
    candidate = unquote(raw).strip()
    candidate = _TEL_PREFIX_RE.sub("", candidate).split("?")[0].split(";")[0].strip()
    candidate = re.sub(r"\s+", " ", candidate)
    if not candidate:
        return None

    digits = re.sub(r"\D", "", candidate)
    if len(digits) < 7 or len(digits) > 15:
        return None

    # Reject obvious fake / placeholder numbers and ISO dates
    if len(set(digits)) <= 2:
        return None
    if digits in {"1234567890", "0123456789", "9876543210"}:
        return None
    if re.fullmatch(r"(19|20)\d{2}[\-./]\d{2}[\-./]\d{2}", candidate):
        return None

    return candidate


def _iter_jsonld_nodes(soup: BeautifulSoup) -> List[dict]:
    nodes: List[dict] = []
    for script in soup.find_all("script", attrs={"type": re.compile(r"ld\+json", re.I)}):
        raw = script.string or script.get_text() or ""
        raw = raw.strip()
        if not raw:
            continue
        try:
            data = json.loads(raw)
        except Exception:
            continue
        stack = [data]
        while stack:
            cur = stack.pop()
            if isinstance(cur, dict):
                nodes.append(cur)
                graph = cur.get("@graph")
                if isinstance(graph, list):
                    stack.extend(graph)
                for val in cur.values():
                    if isinstance(val, (dict, list)):
                        stack.append(val)
            elif isinstance(cur, list):
                stack.extend(cur)
    return nodes


def extract_contacts_from_soup(
    soup: BeautifulSoup,
    visible_text: str,
    raw_html: str = "",
) -> Tuple[List[str], List[str], Optional[float], Optional[int]]:
    """
    Extract (emails, phones, rating, review_count) from parsed HTML.

    Priority:
    1. Explicit `mailto:` / `tel:` anchors
    2. Schema.org JSON-LD (`email`, `telephone`, `aggregateRating`)
    3. Regex fallback on visible text (and raw HTML for obfuscated attributes)
    """
    emails: List[str] = []
    email_seen = set()
    phones: List[str] = []
    phone_seen = set()
    rating: Optional[float] = None
    review_count: Optional[int] = None

    def add_email(val: Any) -> None:
        if not isinstance(val, str):
            return
        c = clean_email(val)
        if c and c not in email_seen:
            email_seen.add(c)
            emails.append(c)

    def add_phone(val: Any) -> None:
        if not isinstance(val, str):
            return
        c = clean_phone(val)
        if not c:
            return
        digits_key = re.sub(r"\D", "", c)[-10:]
        if digits_key and digits_key not in phone_seen:
            phone_seen.add(digits_key)
            phones.append(c)

    # 1. Explicit mailto: and tel: links
    for anchor in soup.find_all("a", href=True):
        href = (anchor.get("href") or "").strip()
        if _MAILTO_PREFIX_RE.match(href):
            addr = _MAILTO_PREFIX_RE.sub("", href).split("?", 1)[0]
            add_email(addr)
        elif _TEL_PREFIX_RE.match(href):
            add_phone(href)

    # 2. Schema.org JSON-LD metadata
    for node in _iter_jsonld_nodes(soup):
        if "email" in node:
            add_email(node.get("email"))
        if "telephone" in node:
            tel = node.get("telephone")
            if isinstance(tel, list):
                for item in tel:
                    add_phone(item)
            else:
                add_phone(tel)
        agg = node.get("aggregateRating")
        if isinstance(agg, dict):
            try:
                rv = float(agg.get("ratingValue"))
                if 0 < rv <= 5.0 and rating is None:
                    rating = round(rv, 2)
            except (TypeError, ValueError):
                pass
            try:
                rc_raw = agg.get("reviewCount") or agg.get("ratingCount")
                if rc_raw is not None and review_count is None:
                    rc = int(float(rc_raw))
                    if rc >= 0:
                        review_count = rc
            except (TypeError, ValueError):
                pass

    # 3. Text & raw HTML regex fallback for emails
    for e in extract_all_emails(visible_text):
        add_email(e)
    if not emails and raw_html:
        for e in extract_all_emails(raw_html):
            add_email(e)

    # 4. Contextual & standard phone patterns on visible text
    if visible_text:
        for m in _PHONE_CONTEXT_RE.findall(visible_text):
            add_phone(m)
        for m in _PHONE_INTL_RE.findall(visible_text):
            add_phone(m)
        for m in _PHONE_IN_LOCAL_RE.findall(visible_text):
            add_phone(m)

    # Sort emails so non-noreply addresses come first
    emails.sort(key=lambda x: (1 if x.startswith(_LOW_PRIORITY_PREFIXES) else 0))
    return emails, phones, rating, review_count
