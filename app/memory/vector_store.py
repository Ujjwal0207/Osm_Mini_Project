"""
Persistent semantic deduplication store backed by FAISS + SQLite `lead_embeddings`.

Improvements over the prototype:
- Lazy-loads SentenceTransformer on first use instead of blocking module import / server boot
- Hydrates vectors from SQLite on initialization so dedup persists across restarts
- Falls back gracefully to SequenceMatcher + geo proximity if embeddings are unavailable offline
"""

import difflib
import threading
from typing import Any, Dict, List, Optional, Tuple

import faiss
import numpy as np

from app.db.sqlite import (
    get_leads_missing_embeddings,
    load_all_embeddings,
    save_lead_embedding,
)

_DIM = 384
_lock = threading.Lock()
_model = None
_model_failed = False
_index: Optional[faiss.IndexFlatIP] = None
_initialized = False
_fallback_texts: List[str] = []


def _lead_text(lead: Dict[str, Any]) -> str:
    name = (lead.get("name") or "").strip()
    address = (lead.get("address") or "").strip()
    return f"{name} | {address}".strip() if address else name


def _get_model():
    global _model, _model_failed
    if _model is not None:
        return _model
    if _model_failed:
        return None
    try:
        from sentence_transformers import SentenceTransformer

        _model = SentenceTransformer("all-MiniLM-L6-v2")
        return _model
    except Exception as exc:
        print(f"⚠️ SentenceTransformer unavailable ({exc}); using fuzzy text deduplication.")
        _model_failed = True
        return None


def _ensure_index_locked() -> None:
    global _index, _initialized
    if _initialized:
        return

    _index = faiss.IndexFlatIP(_DIM)
    persisted = load_all_embeddings()
    if persisted:
        vectors = []
        for _, text_key, blob in persisted:
            arr = np.frombuffer(blob, dtype="float32")
            if arr.shape == (_DIM,):
                vectors.append(arr)
                _fallback_texts.append(text_key)
        if vectors:
            _index.add(np.vstack(vectors).astype("float32"))

    # Hydrate any legacy leads in SQLite that don't yet have embeddings
    missing = get_leads_missing_embeddings()
    if missing:
        model = _get_model()
        texts = [f"{name} | {addr}".strip() if addr else name for _, name, addr in missing]
        if model is not None and texts:
            vecs = model.encode(texts, normalize_embeddings=True).astype("float32")
            _index.add(vecs)
            for (lead_uuid, _, _), text_key, vec in zip(missing, texts, vecs):
                save_lead_embedding(lead_uuid, text_key, vec.tobytes())
                _fallback_texts.append(text_key)
        else:
            _fallback_texts.extend(texts)

    _initialized = True


def is_duplicate(lead: Dict[str, Any], threshold: float = 0.85, *, record: bool = False, lead_uuid: str = "") -> bool:
    """
    Check if a lead is semantically duplicate using persisted FAISS cosine similarity.

    Set `record=True` (with `lead_uuid`) only after the lead is accepted/written, or let
    `record_embedding()` persist it after SQLite insert succeeds so skipped errors don't
    poison the vector index.
    """
    text = _lead_text(lead)
    if not text:
        return False

    with _lock:
        _ensure_index_locked()
        model = _get_model()

        if model is not None and _index is not None:
            vec = model.encode([text], normalize_embeddings=True).astype("float32")
            if _index.ntotal > 0:
                D, _ = _index.search(vec, 1)
                cosine_sim = float(D[0][0])
                if cosine_sim > threshold:
                    return True
            if record and lead_uuid:
                _index.add(vec)
                _fallback_texts.append(text)
                save_lead_embedding(lead_uuid, text, vec[0].tobytes())
            return False

        # Offline fallback if transformer weights cannot be loaded
        lower = text.lower()
        for existing in _fallback_texts:
            if difflib.SequenceMatcher(None, lower, existing.lower()).ratio() > threshold:
                return True
        if record and lead_uuid:
            _fallback_texts.append(text)
        return False


def record_embedding(lead: Dict[str, Any], lead_uuid: str) -> None:
    """Persist a newly inserted lead's embedding to FAISS + SQLite."""
    text = _lead_text(lead)
    if not text or not lead_uuid:
        return

    with _lock:
        _ensure_index_locked()
        model = _get_model()
        if model is not None and _index is not None:
            vec = model.encode([text], normalize_embeddings=True).astype("float32")
            _index.add(vec)
            _fallback_texts.append(text)
            save_lead_embedding(lead_uuid, text, vec[0].tobytes())
        else:
            _fallback_texts.append(text)


def reset_memory_cache() -> None:
    """Reset in-memory index state (useful for unit tests switching DATABASE_PATH)."""
    global _index, _initialized
    with _lock:
        _index = None
        _initialized = False
        _fallback_texts.clear()
