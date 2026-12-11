from contextlib import asynccontextmanager
from typing import Optional

from fastapi import BackgroundTasks, FastAPI, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from app.agent.agent import (
    AGENT_STATS,
    get_agent_stats_snapshot,
    is_agent_running,
    request_stop,
    run_agent,
)
from app.core.http import close_http_client
from app.db.sqlite import count_leads, get_all_leads, get_recent_runs, init_db


@asynccontextmanager
async def lifespan(app: FastAPI):
    init_db()
    yield
    await close_http_client()


app = FastAPI(title="OSM Agentic AI API", version="2.0.0", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["*"],
)


@app.post("/run")
async def run(
    query: str,
    bg: BackgroundTasks,
    source: str = Query(default="hybrid", pattern="^(hybrid|gmaps|osm)$"),
    limit: int = Query(default=80, ge=1, le=200),
):
    clean_query = (query or "").strip()
    if not clean_query:
        return JSONResponse(
            status_code=400,
            content={"error": "Query cannot be empty."},
        )

    if is_agent_running():
        return JSONResponse(
            status_code=409,
            content={
                "status": "already_running",
                "detail": "An agent run is already in progress. Wait for it to finish or click Stop.",
            },
        )

    bg.add_task(run_agent, clean_query, source, limit)
    return {"status": "Agent started", "source": source, "limit": limit}


@app.post("/stop")
async def stop():
    """Stop generating/scraping new leads while letting queued Google Sheets sync & sort finish."""
    stopped = request_stop()
    return {
        "status": "stopping" if stopped else "idle",
        "stopped": stopped,
        "stats": get_agent_stats_snapshot(),
    }


@app.get("/leads")
async def get_leads(
    q: str = "",
    min_rating: Optional[float] = Query(default=None, ge=0.0, le=5.0),
    source: str = "",
    has_phone: bool = False,
    has_email: bool = False,
    limit: Optional[int] = Query(default=None, ge=1, le=1000),
):
    """Return leads stored in SQLite (source of truth), with optional filters & FTS5 search."""
    return get_all_leads(
        q=q,
        min_rating=min_rating,
        source=source,
        has_phone=has_phone,
        has_email=has_email,
        limit=limit,
    )


@app.get("/leads/count")
async def get_leads_count():
    return {"count": count_leads()}


@app.get("/runs")
async def get_runs(limit: int = Query(default=20, ge=1, le=100)):
    """Return recent discovery run audit history from SQLite."""
    return get_recent_runs(limit=limit)


@app.get("/stats")
async def get_stats():
    """Return live agent & Google Sheets sync statistics."""
    return get_agent_stats_snapshot()


@app.get("/health")
async def health():
    return {
        "status": "ok",
        "leads_count": count_leads(),
        "agent_status": AGENT_STATS.get("status", "idle"),
    }
