import asyncio
import random
import time
import weakref
from typing import Dict


class LoopSafeLock:
    """Lazily bind an asyncio.Lock per running event loop (safe on Python 3.9)."""

    def __init__(self) -> None:
        self._locks: "weakref.WeakKeyDictionary[asyncio.AbstractEventLoop, asyncio.Lock]" = (
            weakref.WeakKeyDictionary()
        )

    def get(self) -> asyncio.Lock:
        loop = asyncio.get_running_loop()
        lock = self._locks.get(loop)
        if lock is None:
            lock = asyncio.Lock()
            self._locks[loop] = lock
        return lock

    def locked(self) -> bool:
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return False
        lock = self._locks.get(loop)
        return lock.locked() if lock is not None else False

    async def __aenter__(self) -> None:
        await self.get().acquire()

    async def __aexit__(self, exc_type, exc, tb) -> None:
        self.get().release()


class LoopSafeSemaphore:
    """Lazily bind an asyncio.Semaphore per running event loop (safe on Python 3.9)."""

    def __init__(self, value: int = 1) -> None:
        self._value = max(1, int(value))
        self._sems: "weakref.WeakKeyDictionary[asyncio.AbstractEventLoop, asyncio.Semaphore]" = (
            weakref.WeakKeyDictionary()
        )

    def get(self) -> asyncio.Semaphore:
        loop = asyncio.get_running_loop()
        sem = self._sems.get(loop)
        if sem is None:
            sem = asyncio.Semaphore(self._value)
            self._sems[loop] = sem
        return sem

    async def __aenter__(self) -> None:
        await self.get().acquire()

    async def __aexit__(self, exc_type, exc, tb) -> None:
        self.get().release()


class AsyncRateLimiter:
    """Enforce a minimum time interval (plus optional jitter) between acquisitions."""

    def __init__(self, min_interval_s: float = 0.5, jitter_s: float = 0.0) -> None:
        self.min_interval_s = max(0.0, float(min_interval_s))
        self.jitter_s = max(0.0, float(jitter_s))
        self._lock = LoopSafeLock()
        self._next_allowed = 0.0

    async def acquire(self) -> None:
        async with self._lock:
            now = time.monotonic()
            if now < self._next_allowed:
                await asyncio.sleep(self._next_allowed - now)
                now = time.monotonic()
            jitter = random.uniform(0.0, self.jitter_s) if self.jitter_s > 0 else 0.0
            self._next_allowed = now + self.min_interval_s + jitter


class DomainRateLimiter:
    """Per-domain interval limiter so concurrent scrapes never flood the same host."""

    def __init__(self, min_interval_s: float = 1.2) -> None:
        self.min_interval_s = max(0.0, float(min_interval_s))
        self._guard = LoopSafeLock()
        self._domains: Dict[str, AsyncRateLimiter] = {}

    async def acquire(self, domain: str) -> None:
        key = (domain or "").strip().lower()
        if not key:
            return
        async with self._guard:
            limiter = self._domains.get(key)
            if limiter is None:
                if len(self._domains) >= 2048:
                    self._domains.clear()
                limiter = AsyncRateLimiter(self.min_interval_s)
                self._domains[key] = limiter
        await limiter.acquire()


class CircuitBreaker:
    """Trips after consecutive failures to fail fast until recovery_seconds elapses."""

    def __init__(self, failure_threshold: int = 3, recovery_seconds: float = 60.0) -> None:
        self.failure_threshold = max(1, int(failure_threshold))
        self.recovery_seconds = max(1.0, float(recovery_seconds))
        self._failures = 0
        self._opened_until = 0.0
        self._lock = LoopSafeLock()

    async def is_open(self) -> bool:
        async with self._lock:
            if self._opened_until == 0.0:
                return False
            if time.monotonic() >= self._opened_until:
                self._opened_until = 0.0
                self._failures = 0
                return False
            return True

    async def record_success(self) -> None:
        async with self._lock:
            self._failures = 0
            self._opened_until = 0.0

    async def record_failure(self) -> bool:
        """Record a failure and return True if the circuit just opened."""
        async with self._lock:
            self._failures += 1
            if self._failures >= self.failure_threshold:
                self._opened_until = time.monotonic() + self.recovery_seconds
                return True
            return False
