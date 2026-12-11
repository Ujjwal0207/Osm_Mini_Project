import asyncio
from typing import Optional

import httpx

from app.core.rate_limit import LoopSafeLock

_client: Optional[httpx.AsyncClient] = None
_client_loop: Optional[asyncio.AbstractEventLoop] = None
_client_lock = LoopSafeLock()


async def get_http_client() -> httpx.AsyncClient:
    """Return a shared, pooled httpx.AsyncClient bound safely to the running event loop."""
    global _client, _client_loop
    running_loop = asyncio.get_running_loop()
    if _client is not None and not _client.is_closed and _client_loop is running_loop:
        return _client

    async with _client_lock:
        running_loop = asyncio.get_running_loop()
        if _client is not None and not _client.is_closed and _client_loop is not running_loop:
            try:
                await _client.aclose()
            except Exception:
                pass
            _client = None

        if _client is None or _client.is_closed:
            _client = httpx.AsyncClient(
                timeout=httpx.Timeout(connect=6.0, read=15.0, write=10.0, pool=5.0),
                limits=httpx.Limits(max_connections=40, max_keepalive_connections=15),
                http2=False,
            )
            _client_loop = running_loop
    return _client


async def close_http_client() -> None:
    """Close the shared httpx.AsyncClient cleanly on application shutdown."""
    global _client, _client_loop
    async with _client_lock:
        if _client is not None and not _client.is_closed:
            try:
                await _client.aclose()
            except Exception:
                pass
        _client = None
        _client_loop = None
