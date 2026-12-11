"""
External website scraping side-layer inspired by gosom/google-maps-scraper.

Features:
- SSRF guard blocking private, loopback, link-local, multicast, and reserved IPs
- Hop-by-hop redirect validation (same-site & HTTPS downgrade checks on contact pages)
- Streaming response cap (1.5 MiB) & MIME filtering (skips PDFs/images/binaries)
- Per-domain rate limiting + semaphore concurrency control
- Same-site contact/about page discovery (max 3 fallback pages)
- Persistent SQLite `website_cache` integration (7-day TTL)
"""

import asyncio
import ipaddress
import re
import socket
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import urljoin, urlparse, urlunparse

import httpx
from bs4 import BeautifulSoup

from app.core.http import get_http_client
from app.core.rate_limit import DomainRateLimiter, LoopSafeSemaphore
from app.tools.email import extract_contacts_from_soup

_MAX_HTML_BYTES = 1_500_000
_MAX_REDIRECTS = 5
_MAX_CONTACT_PAGES = 3
_PAGE_TIMEOUT_S = 8.0

_SCRAPE_SEM = LoopSafeSemaphore(8)
_DOMAIN_LIMITER = DomainRateLimiter(min_interval_s=1.2)

_SCRAPER_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
        "AppleWebKit/537.36 (KHTML, like Gecko) "
        "Chrome/124.0.0.0 Safari/537.36 OSMAgenticAI/2.0"
    ),
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9",
}


def _is_public_ip(ip_str: str) -> bool:
    try:
        ip = ipaddress.ip_address(ip_str)
        if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
            ip = ip.ipv4_mapped
        return not (
            ip.is_private
            or ip.is_loopback
            or ip.is_link_local
            or ip.is_reserved
            or ip.is_multicast
            or ip.is_unspecified
        )
    except ValueError:
        return False


def is_safe_url(url: str) -> bool:
    """Validate HTTP(S) scheme, absence of embedded credentials, and public DNS IPs."""
    try:
        parsed = urlparse(url)
        if parsed.scheme not in ("http", "https"):
            return False
        if parsed.username or parsed.password:
            return False
        hostname = parsed.hostname
        if not hostname:
            return False
        if hostname.lower() in ("localhost", "localhost.localdomain", "broadcasthost"):
            return False

        addr_info = socket.getaddrinfo(hostname, None)
        if not addr_info:
            return False
        for _, _, _, _, sockaddr in addr_info:
            if not _is_public_ip(sockaddr[0]):
                return False
        return True
    except Exception:
        return False


def _same_site(base_url: str, target_url: str) -> bool:
    """Allow common www. prefix differences & http->https, block external domains."""
    try:
        base = urlparse(base_url)
        target = urlparse(target_url)
    except Exception:
        return False
    if target.scheme not in ("http", "https") or target.username or target.password:
        return False
    base_host = (base.hostname or "").lower().removeprefix("www.")
    target_host = (target.hostname or "").lower().removeprefix("www.")
    if not base_host or base_host != target_host:
        return False
    return (base.port or "") == (target.port or "")


def _contact_link_rank(label: str) -> int:
    words = re.findall(r"[a-z]+", (label or "").lower())
    rank = 0
    for w in words:
        if w in {"contact", "contacts", "kontakt", "impressum", "reach"}:
            return 1
        if w in {"about", "team", "staff", "support", "clinic", "hospital"}:
            rank = 2
    return rank


def discover_contact_pages(soup: BeautifulSoup, page_url: str) -> List[str]:
    """Discover up to 3 same-site contact/about links, prioritizing contact pages."""
    base_tag = soup.find("base", href=True)
    link_base = page_url
    if base_tag and isinstance(base_tag.get("href"), str):
        candidate_base = urljoin(page_url, base_tag["href"].strip())
        if urlparse(candidate_base).scheme in ("http", "https"):
            link_base = candidate_base

    base_parsed = urlparse(page_url)
    base_key = (
        (base_parsed.hostname or "").lower().removeprefix("www.")
        + base_parsed.path.rstrip("/")
        + ("?" + base_parsed.query if base_parsed.query else "")
    )
    seen = {base_key}
    candidates: List[Tuple[int, str]] = []

    for anchor in soup.find_all("a", href=True):
        href = (anchor.get("href") or "").strip()
        if not href or href.startswith(("#", "mailto:", "tel:", "javascript:")):
            continue
        target = urljoin(link_base, href)
        if not _same_site(page_url, target):
            continue

        parsed = urlparse(target)
        clean_target = urlunparse(parsed._replace(fragment=""))
        key = (
            (parsed.hostname or "").lower().removeprefix("www.")
            + parsed.path.rstrip("/")
            + ("?" + parsed.query if parsed.query else "")
        )
        if key in seen:
            continue

        rank = _contact_link_rank(parsed.path + " " + anchor.get_text(" ", strip=True))
        if rank == 0:
            continue
        seen.add(key)
        candidates.append((rank, clean_target))

    candidates.sort(key=lambda item: item[0])
    return [url for _, url in candidates[:_MAX_CONTACT_PAGES]]


async def _safe_fetch_html(
    url: str,
    *,
    contact_origin: Optional[str] = None,
) -> Tuple[str, str]:
    """
    Fetch HTML safely with manual redirect validation, per-domain pacing,
    MIME filtering, and a 1.5 MiB body limit. Returns (final_url, html_text).
    """
    current_url = (url or "").strip()
    if not current_url:
        return "", ""

    client = await get_http_client()
    prev_scheme = urlparse(current_url).scheme

    for _ in range(_MAX_REDIRECTS + 1):
        if contact_origin and not _same_site(contact_origin, current_url):
            return "", ""

        safe = await asyncio.to_thread(is_safe_url, current_url)
        if not safe:
            return "", ""

        host = urlparse(current_url).hostname or ""
        await _DOMAIN_LIMITER.acquire(host)

        try:
            async with client.stream(
                "GET",
                current_url,
                headers=_SCRAPER_HEADERS,
                timeout=_PAGE_TIMEOUT_S,
                follow_redirects=False,
            ) as resp:
                if resp.status_code in (301, 302, 303, 307, 308):
                    loc = resp.headers.get("location", "").strip()
                    if not loc:
                        return "", ""
                    next_url = urljoin(current_url, loc)
                    next_scheme = urlparse(next_url).scheme
                    if contact_origin and prev_scheme == "https" and next_scheme != "https":
                        return "", ""
                    prev_scheme = next_scheme
                    current_url = next_url
                    continue

                if resp.status_code >= 400:
                    return "", ""

                ctype = (resp.headers.get("content-type") or "").lower()
                if ctype and not any(
                    allowed in ctype
                    for allowed in ("text/html", "application/xhtml", "text/plain", "application/json")
                ):
                    return "", ""

                cl_header = resp.headers.get("content-length")
                if cl_header and cl_header.isdigit() and int(cl_header) > _MAX_HTML_BYTES:
                    return "", ""

                chunks: List[bytes] = []
                total = 0
                async for chunk in resp.aiter_bytes():
                    total += len(chunk)
                    if total > _MAX_HTML_BYTES:
                        return "", ""
                    chunks.append(chunk)

                raw_bytes = b"".join(chunks)
                encoding = resp.encoding or "utf-8"
                return str(resp.url), raw_bytes.decode(encoding, errors="replace")
        except (httpx.HTTPError, httpx.TimeoutException, UnicodeDecodeError):
            return "", ""

    return "", ""


async def fetch_text(url: str) -> str:
    """Backward-compatible helper to safely fetch and extract plain text from a URL."""
    async with _SCRAPE_SEM:
        _, html = await _safe_fetch_html(url)
    if not html:
        return ""
    soup = BeautifulSoup(html, "lxml")
    return soup.get_text(" ", strip=True)


async def enrich_from_website(
    url: str,
    *,
    need_email: bool = True,
    need_phone: bool = True,
    need_rating: bool = False,
) -> Dict[str, Any]:
    """
    Side-layer external web scraper:
    1. Checks SQLite `website_cache` (7-day TTL)
    2. Fetches homepage and extracts mailto/tel/JSON-LD/text contacts
    3. If email or phone is still missing, follows up to 3 same-site contact/about pages
    """
    clean_url = (url or "").strip()
    if not clean_url:
        return {"emails": [], "phones": [], "rating": None, "review_count": None, "cached": False}

    if not clean_url.startswith(("http://", "https://")):
        clean_url = f"https://{clean_url}"

    # Check persistent website_cache first
    from app.db.sqlite import get_cached_website, save_cached_website

    cached = await asyncio.to_thread(get_cached_website, clean_url)
    if cached is not None:
        return {**cached, "cached": True}

    all_emails: List[str] = []
    all_phones: List[str] = []
    best_rating: Optional[float] = None
    best_reviews: Optional[int] = None

    def _merge(emails: List[str], phones: List[str], rating: Optional[float], reviews: Optional[int]) -> None:
        nonlocal best_rating, best_reviews
        for e in emails:
            if e not in all_emails:
                all_emails.append(e)
        for p in phones:
            if p not in all_phones:
                all_phones.append(p)
        if best_rating is None and rating is not None:
            best_rating = rating
        if best_reviews is None and reviews is not None:
            best_reviews = reviews

    async with _SCRAPE_SEM:
        final_url, html = await _safe_fetch_html(clean_url)
        if html:
            soup = BeautifulSoup(html, "lxml")
            text = soup.get_text(" ", strip=True)
            emails, phones, rating, reviews = extract_contacts_from_soup(soup, text, html)
            _merge(emails, phones, rating, reviews)

            still_need_email = need_email and not all_emails
            still_need_phone = need_phone and not all_phones
            if still_need_email or still_need_phone:
                contact_urls = discover_contact_pages(soup, final_url or clean_url)
                for contact_url in contact_urls:
                    if (not need_email or all_emails) and (not need_phone or all_phones):
                        break
                    _, sub_html = await _safe_fetch_html(
                        contact_url,
                        contact_origin=final_url or clean_url,
                    )
                    if not sub_html:
                        continue
                    sub_soup = BeautifulSoup(sub_html, "lxml")
                    sub_text = sub_soup.get_text(" ", strip=True)
                    s_emails, s_phones, s_rating, s_reviews = extract_contacts_from_soup(
                        sub_soup, sub_text, sub_html
                    )
                    _merge(s_emails, s_phones, s_rating, s_reviews)

    result = {
        "emails": all_emails,
        "phones": all_phones,
        "rating": best_rating if need_rating or best_rating is not None else None,
        "review_count": best_reviews,
        "cached": False,
    }
    if final_url:
        await asyncio.to_thread(save_cached_website, clean_url, result)
    return result
