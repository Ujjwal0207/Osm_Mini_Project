import type { AgentStats, ConnectionHealth, Lead, ScrapeSource } from "../types/lead";

function normalizeBaseUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim();
  if (!trimmed) return "/api";
  return trimmed.replace(/\/+$/, "");
}

async function fetchWithTimeout(
  url: string,
  options: RequestInit = {},
  timeoutMs = 8000,
): Promise<Response> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    window.clearTimeout(timer);
  }
}

async function parseErrorMessage(resp: Response): Promise<string> {
  try {
    const data = (await resp.json()) as { detail?: string; error?: string };
    return data.error || data.detail || `HTTP ${resp.status}`;
  } catch {
    return `HTTP ${resp.status} ${resp.statusText}`.trim();
  }
}

export async function fetchStats(baseUrl: string): Promise<AgentStats> {
  const base = normalizeBaseUrl(baseUrl);
  const resp = await fetchWithTimeout(`${base}/stats`, { method: "GET" }, 5000);
  if (!resp.ok) {
    throw new Error(await parseErrorMessage(resp));
  }
  const data = (await resp.json()) as Partial<AgentStats>;
  return {
    status: data.status ?? "idle",
    stop_requested: Boolean(data.stop_requested ?? false),
    run_id: data.run_id ?? null,
    source: data.source ?? "hybrid",
    last_query: data.last_query ?? null,
    started_at: typeof data.started_at === "number" ? data.started_at : null,
    finished_at: typeof data.finished_at === "number" ? data.finished_at : null,
    pages_processed: Number(data.pages_processed ?? 0),
    gmaps_count: Number(data.gmaps_count ?? 0),
    osm_count: Number(data.osm_count ?? 0),
    leads_written: Number(data.leads_written ?? 0),
    leads_updated: Number(data.leads_updated ?? 0),
    skipped_duplicates: Number(data.skipped_duplicates ?? 0),
    external_enriched: Number(data.external_enriched ?? 0),
    errors: Number(data.errors ?? 0),
    gmaps_status: data.gmaps_status,
    overpass_status: data.overpass_status,
    sheets_enabled: Boolean(data.sheets_enabled ?? false),
    sheets_status: data.sheets_status ?? "idle",
    sheets_queued: Number(data.sheets_queued ?? 0),
    sheets_synced: Number(data.sheets_synced ?? 0),
    sheets_errors: Number(data.sheets_errors ?? 0),
  };
}

export async function fetchLeads(baseUrl: string): Promise<Lead[]> {
  const base = normalizeBaseUrl(baseUrl);
  const resp = await fetchWithTimeout(`${base}/leads`, { method: "GET" }, 10000);
  if (!resp.ok) {
    throw new Error(await parseErrorMessage(resp));
  }
  const data = (await resp.json()) as unknown;
  if (!Array.isArray(data)) return [];
  return data.map((row: Record<string, unknown>) => ({
    uuid: String(row.uuid ?? ""),
    name: String(row.name ?? ""),
    address: String(row.address ?? ""),
    phone: String(row.phone ?? ""),
    website: String(row.website ?? ""),
    email: String(row.email ?? ""),
    lat: typeof row.lat === "number" && Number.isFinite(row.lat) ? row.lat : null,
    lon: typeof row.lon === "number" && Number.isFinite(row.lon) ? row.lon : null,
    query: String(row.query ?? ""),
    created_at: String(row.created_at ?? ""),
    category: String(row.category ?? ""),
    rating: typeof row.rating === "number" && Number.isFinite(row.rating) ? row.rating : null,
    review_count:
      typeof row.review_count === "number" && Number.isFinite(row.review_count)
        ? row.review_count
        : null,
    open_hours: String(row.open_hours ?? ""),
    source: String(row.source ?? "osm"),
    place_id: String(row.place_id ?? ""),
    quality_score: Number(row.quality_score ?? 0),
    updated_at: String(row.updated_at ?? row.created_at ?? ""),
  }));
}

export async function fetchLeadsCount(baseUrl: string): Promise<number> {
  const base = normalizeBaseUrl(baseUrl);
  const resp = await fetchWithTimeout(`${base}/leads/count`, { method: "GET" }, 5000);
  if (!resp.ok) {
    throw new Error(await parseErrorMessage(resp));
  }
  const data = (await resp.json()) as { count?: number };
  return Number(data.count ?? 0);
}

export async function triggerAgentRun(
  baseUrl: string,
  query: string,
  source: ScrapeSource = "hybrid",
  limit = 60,
): Promise<{ status: string }> {
  const base = normalizeBaseUrl(baseUrl);
  const params = new URLSearchParams({
    query: query.trim(),
    source,
    limit: String(limit),
  });
  const resp = await fetchWithTimeout(
    `${base}/run?${params.toString()}`,
    { method: "POST" },
    8000,
  );
  if (!resp.ok) {
    throw new Error(await parseErrorMessage(resp));
  }
  return (await resp.json()) as { status: string };
}

export async function stopAgentRun(
  baseUrl: string,
): Promise<{ status: string; stopped: boolean; stats?: AgentStats }> {
  const base = normalizeBaseUrl(baseUrl);
  const resp = await fetchWithTimeout(`${base}/stop`, { method: "POST" }, 5000);
  if (!resp.ok) {
    throw new Error(await parseErrorMessage(resp));
  }
  return (await resp.json()) as { status: string; stopped: boolean; stats?: AgentStats };
}

export async function testBackendHealth(baseUrl: string): Promise<ConnectionHealth> {
  const start = performance.now();
  try {
    const [stats, leadCount] = await Promise.all([
      fetchStats(baseUrl),
      fetchLeadsCount(baseUrl),
    ]);
    return {
      ok: true,
      latencyMs: Math.round(performance.now() - start),
      checkedAt: Date.now(),
      stats,
      leadCount,
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: null,
      checkedAt: Date.now(),
      stats: null,
      leadCount: null,
      error: err instanceof Error ? err.message : "Failed to reach backend",
    };
  }
}
