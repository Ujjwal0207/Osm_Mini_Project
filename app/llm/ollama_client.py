# Ollama LLM client with pooling, concurrency cap, strict JSON mode, and circuit breaker

import asyncio
import os

import httpx
from dotenv import load_dotenv

from app.core.http import get_http_client
from app.core.rate_limit import CircuitBreaker, LoopSafeSemaphore

load_dotenv()

OLLAMA_BASE_URL = os.getenv("OLLAMA_BASE_URL", "http://localhost:11434").rstrip("/")
OLLAMA_MODEL = os.getenv("OLLAMA_MODEL", "llama3.2")
OLLAMA_ENABLED = os.getenv("OLLAMA_ENABLED", "true").lower() in {"1", "true", "yes"}

_LLM_SEM = LoopSafeSemaphore(max(1, int(os.getenv("OLLAMA_CONCURRENCY", "2"))))
_LLM_CIRCUIT = CircuitBreaker(failure_threshold=3, recovery_seconds=60.0)


async def call_llm(prompt: str) -> str:
    if not OLLAMA_ENABLED:
        return ""

    if await _LLM_CIRCUIT.is_open():
        return ""

    client = await get_http_client()
    payload = {
        "model": OLLAMA_MODEL,
        "prompt": prompt,
        "stream": False,
        "format": "json",
        "options": {
            "num_predict": 160,
            "temperature": 0.1,
        },
    }

    async with _LLM_SEM:
        if await _LLM_CIRCUIT.is_open():
            return ""
        try:
            response = await client.post(
                f"{OLLAMA_BASE_URL}/api/generate",
                json=payload,
                timeout=25.0,
            )
            response.raise_for_status()
            data = response.json()
            await _LLM_CIRCUIT.record_success()
            return str(data.get("response") or "")
        except (httpx.TimeoutException, httpx.HTTPError, ValueError) as exc:
            tripped = await _LLM_CIRCUIT.record_failure()
            if tripped:
                print(f"⚠️ Ollama circuit breaker opened after repeated failures ({exc}); using deterministic normalization.")
            return ""
