import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Code2,
  Columns2,
  Download,
  Map as MapIcon,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  Square,
  Table2,
} from "lucide-react";
import type {
  AgentStats,
  ConnectionHealth,
  Lead,
  ScrapeSource,
  WorkspaceSettings,
} from "../types/lead";
import { AMENITY_CHIPS, parseQueryIntent } from "../lib/overpassParser";
import { leadsToCsv, triggerFileDownload } from "../lib/leadUtils";
import { LeadMap } from "../components/LeadMap";
import { LeadsTable } from "../components/LeadsTable";

interface WorkbenchViewProps {
  leads: Lead[];
  loadingLeads: boolean;
  stats: AgentStats | null;
  health: ConnectionHealth | null;
  settings: WorkspaceSettings;
  resolvedTheme: "light" | "dark";
  initialQuery?: string;
  initialBatchFilter?: string;
  onRunAgent: (query: string, source?: ScrapeSource, limit?: number) => Promise<boolean>;
  onStopAgent: () => Promise<void>;
  onRefresh: () => Promise<void>;
  onSelectLead: (lead: Lead) => void;
  selectedUuid: string | null;
  onOpenOnboarding: () => void;
  baselineCount: number | null;
}

type ViewMode = "split" | "table" | "map";

export function WorkbenchView({
  leads,
  loadingLeads,
  stats,
  health,
  settings,
  resolvedTheme,
  initialQuery = "",
  initialBatchFilter = "all",
  onRunAgent,
  onStopAgent,
  onRefresh,
  onSelectLead,
  selectedUuid,
  onOpenOnboarding,
  baselineCount,
}: WorkbenchViewProps) {
  const [queryInput, setQueryInput] = useState(
    initialQuery || stats?.last_query || settings.savedPresets[0] || "",
  );
  const [sourceMode, setSourceMode] = useState<ScrapeSource>("hybrid");
  const [maxLeads, setMaxLeads] = useState<number>(60);
  const [stopping, setStopping] = useState(false);
  const [showQl, setShowQl] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const [searchFilter, setSearchFilter] = useState("");
  const [batchFilter, setBatchFilter] = useState(initialBatchFilter);
  const [onlyEmail, setOnlyEmail] = useState(false);
  const [onlyPhone, setOnlyPhone] = useState(false);
  const [onlyWebsite, setOnlyWebsite] = useState(false);
  const [onlyRated, setOnlyRated] = useState(false);
  const [onlyGeocoded, setOnlyGeocoded] = useState(false);
  const [viewMode, setViewMode] = useState<ViewMode>("split");
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));

  const queryFieldRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (initialQuery) setQueryInput(initialQuery);
  }, [initialQuery]);

  useEffect(() => {
    if (initialBatchFilter) setBatchFilter(initialBatchFilter);
  }, [initialBatchFilter]);

  const isRunning = stats?.status === "running" || stats?.status === "stopping";
  const isStopping = stats?.status === "stopping" || Boolean(stats?.stop_requested);

  useEffect(() => {
    if (!isRunning) return;
    const timer = window.setInterval(() => {
      setNowSec(Math.floor(Date.now() / 1000));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [isRunning]);

  // '/' keyboard shortcut to focus search filter when not typing
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isEditing =
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.tagName === "SELECT";
      if (!isEditing && e.key === "/") {
        e.preventDefault();
        queryFieldRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const parsedIntent = useMemo(() => parseQueryIntent(queryInput), [queryInput]);

  const queryBatches = useMemo(() => {
    const set = new Set<string>();
    for (const lead of leads) {
      if (lead.query.trim()) set.add(lead.query.trim());
    }
    return Array.from(set).sort();
  }, [leads]);

  const filteredLeads = useMemo(() => {
    const q = searchFilter.trim().toLowerCase();
    return leads.filter((lead) => {
      if (batchFilter !== "all" && lead.query.trim() !== batchFilter) return false;
      if (onlyEmail && !lead.email.trim()) return false;
      if (onlyPhone && !lead.phone.trim()) return false;
      if (onlyWebsite && !lead.website.trim()) return false;
      if (onlyRated && lead.rating === null) return false;
      if (onlyGeocoded && (lead.lat === null || lead.lon === null)) return false;
      if (!q) return true;
      return (
        lead.name.toLowerCase().includes(q) ||
        lead.address.toLowerCase().includes(q) ||
        lead.category.toLowerCase().includes(q) ||
        lead.email.toLowerCase().includes(q) ||
        lead.phone.toLowerCase().includes(q) ||
        lead.query.toLowerCase().includes(q)
      );
    });
  }, [leads, searchFilter, batchFilter, onlyEmail, onlyPhone, onlyWebsite, onlyRated, onlyGeocoded]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = queryInput.trim();
    if (!clean || submitting || isRunning) return;
    setSubmitting(true);
    await onRunAgent(clean, sourceMode, maxLeads);
    setSubmitting(false);
  };

  const handleStopClick = async () => {
    if (stopping || !isRunning) return;
    setStopping(true);
    await onStopAgent();
    setStopping(false);
  };

  const handleApplyAmenity = (keyword: string) => {
    const city = settings.defaultCity.trim() || "Berlin";
    setQueryInput(`${keyword} in ${city}`);
    queryFieldRef.current?.focus();
  };

  const handleClearFilters = () => {
    setSearchFilter("");
    setBatchFilter("all");
    setOnlyEmail(false);
    setOnlyPhone(false);
    setOnlyWebsite(false);
    setOnlyRated(false);
    setOnlyGeocoded(false);
  };

  const elapsedSeconds =
    isRunning && stats?.started_at
      ? Math.max(0, nowSec - Math.floor(stats.started_at))
      : stats?.started_at && stats?.finished_at
        ? Math.max(0, Math.round(stats.finished_at - stats.started_at))
        : null;

  const newLeadsDelta =
    baselineCount !== null ? Math.max(0, leads.length - baselineCount) : null;

  const hasActiveFilters =
    Boolean(searchFilter.trim()) ||
    batchFilter !== "all" ||
    onlyEmail ||
    onlyPhone ||
    onlyWebsite ||
    onlyRated ||
    onlyGeocoded;

  return (
    <div className="workbench">
      <div className="page-bar">
        <div>
          <h1 className="page-bar__title" tabIndex={-1}>
            Discovery Workbench
          </h1>
          <p className="page-bar__subtitle">
            Compose Overpass queries, monitor live enrichment &amp; FAISS deduplication, and inspect geocoded business records.
          </p>
        </div>

        <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
          <button
            type="button"
            className="btn btn--secondary btn--sm"
            onClick={() => void onRefresh()}
            disabled={loadingLeads}
          >
            <RefreshCw size={14} aria-hidden="true" />
            <span>{loadingLeads ? "Refreshing..." : "Sync Now"}</span>
          </button>
          <button
            type="button"
            className="btn btn--secondary btn--sm"
            disabled={filteredLeads.length === 0}
            onClick={() =>
              triggerFileDownload(
                leadsToCsv(filteredLeads),
                "osm_agentic_leads.csv",
                "text/csv;charset=utf-8",
              )
            }
          >
            <Download size={14} aria-hidden="true" />
            <span>CSV ({filteredLeads.length})</span>
          </button>
          <button
            type="button"
            className="btn btn--secondary btn--sm"
            disabled={filteredLeads.length === 0}
            onClick={() =>
              triggerFileDownload(
                JSON.stringify(filteredLeads, null, 2),
                "osm_agentic_leads.json",
                "application/json;charset=utf-8",
              )
            }
          >
            <Download size={14} aria-hidden="true" />
            <span>JSON</span>
          </button>
        </div>
      </div>

      {/* Backend Offline Alert */}
      {health && !health.ok && (
        <div
          className="panel"
          role="alert"
          style={{
            padding: "0.9rem 1rem",
            borderColor: "var(--accent-danger)",
            background: "var(--accent-danger-soft)",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "1rem",
            flexWrap: "wrap",
          }}
        >
          <div style={{ display: "flex", alignItems: "flex-start", gap: "0.65rem" }}>
            <AlertTriangle size={18} style={{ color: "var(--accent-danger)", marginBlockStart: "2px", flexShrink: 0 }} aria-hidden="true" />
            <div>
              <div style={{ fontWeight: 650 }}>FastAPI backend unreachable ({settings.backendUrl})</div>
              <div style={{ fontSize: "0.83rem", color: "var(--ink-secondary)", marginBlockStart: "0.15rem" }}>
                Ensure <code>uvicorn app.main:app --port 8000</code> is running. Error: {health.error}
              </div>
            </div>
          </div>
          <div style={{ display: "flex", gap: "0.5rem" }}>
            <button type="button" className="btn btn--sm" onClick={onOpenOnboarding}>
              Check Endpoint
            </button>
            <button type="button" className="btn btn--sm btn--primary" onClick={() => void onRefresh()}>
              Retry
            </button>
          </div>
        </div>
      )}

      {/* Smart Query Composer */}
      <search>
        <form className="panel composer-card" onSubmit={handleSubmit}>
          <div className="composer-form-row">
            <div className="field">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: "0.5rem" }}>
                <label className="field__label" htmlFor="workbench-query">
                  Business Search Query
                </label>
                <span className="field__hint">
                  Press <kbd className="kbd-hint">/</kbd> to focus · Pattern: <code>X in Y</code> or <code>X near Y</code>
                </span>
              </div>
              <input
                ref={queryFieldRef}
                id="workbench-query"
                name="query"
                className="input"
                type="text"
                required
                value={queryInput}
                onChange={(e) => setQueryInput(e.target.value)}
                placeholder="e.g. dentists in San Francisco"
                autoCorrect="off"
                spellCheck={false}
              />
              <div className="field__error">Enter a search query such as &ldquo;cafe in berlin&rdquo;.</div>
            </div>

            <div className="composer-controls">
              <label htmlFor="source-select" className="visually-hidden">
                Discovery Source
              </label>
              <select
                id="source-select"
                className="select"
                style={{ inlineSize: "auto", minBlockSize: "42px" }}
                value={sourceMode}
                onChange={(e) => setSourceMode(e.target.value as ScrapeSource)}
                disabled={submitting || isRunning}
                aria-label="Discovery source"
              >
                <option value="hybrid">Hybrid (Maps + OSM)</option>
                <option value="gmaps">Google Maps</option>
                <option value="osm">OpenStreetMap</option>
              </select>

              <label htmlFor="limit-select" className="visually-hidden">
                Max Leads
              </label>
              <select
                id="limit-select"
                className="select"
                style={{ inlineSize: "auto", minBlockSize: "42px" }}
                value={maxLeads}
                onChange={(e) => setMaxLeads(Number(e.target.value))}
                disabled={submitting || isRunning}
                aria-label="Maximum leads per run"
              >
                <option value={20}>20 leads</option>
                <option value={40}>40 leads</option>
                <option value={60}>60 leads</option>
                <option value={80}>80 leads</option>
                <option value={120}>120 leads</option>
              </select>

              <button
                type="submit"
                className="btn btn--primary"
                disabled={submitting || isRunning}
              >
                <Play size={15} aria-hidden="true" />
                <span>{submitting ? "Starting..." : isRunning ? "Running..." : "Run Agent"}</span>
              </button>

              {isRunning && (
                <button
                  type="button"
                  className="btn btn--danger"
                  onClick={() => void handleStopClick()}
                  disabled={stopping || isStopping}
                  title="Stop generating new leads and finish sorting Google Sheets"
                >
                  <Square size={14} aria-hidden="true" />
                  <span>{isStopping ? "Draining Sheets..." : "Stop Run"}</span>
                </button>
              )}

              <button
                type="button"
                className="btn btn--secondary"
                onClick={() => setQueryInput("")}
                disabled={!queryInput || isRunning}
              >
                <RotateCcw size={14} aria-hidden="true" />
                <span>Clear</span>
              </button>
            </div>
          </div>

          <div className="composer-meta-row">
            <div style={{ display: "flex", flexWrap: "wrap", gap: "0.35rem", alignItems: "center" }}>
              <span className="mono" style={{ fontSize: "0.72rem", color: "var(--ink-muted)" }}>
                Amenities ({settings.defaultCity || "Berlin"}):
              </span>
              {AMENITY_CHIPS.map((chip) => (
                <button
                  key={chip.keyword}
                  type="button"
                  className="chip-btn"
                  onClick={() => handleApplyAmenity(chip.keyword)}
                >
                  {chip.label}
                </button>
              ))}
            </div>

            <div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
              <span className={`tag ${parsedIntent.mode === "amenity_area" ? "tag--teal" : "tag--amber"}`}>
                {parsedIntent.mode === "amenity_area"
                  ? `Overpass Area · amenity=${parsedIntent.amenity}`
                  : "Overpass Name Regex"}
              </span>
              <button
                type="button"
                className="btn btn--sm btn--ghost"
                aria-expanded={showQl}
                onClick={() => setShowQl((v) => !v)}
              >
                <Code2 size={14} aria-hidden="true" />
                <span>{showQl ? "Hide QL" : "Overpass QL"}</span>
              </button>
            </div>
          </div>

          {showQl && <pre className="ql-code">{parsedIntent.overpassPreview}</pre>}
        </form>
      </search>

      {/* Live Pipeline Telemetry Banner */}
      {stats && (stats.status !== "idle" || stats.last_query) && (
        <section
          className={`run-banner run-banner--${stats.status}`}
          aria-label="Agent pipeline execution status"
        >
          <div className="run-banner__top">
            <div style={{ display: "flex", alignItems: "center", gap: "0.6rem", flexWrap: "wrap" }}>
              <span
                className={`tag ${
                  stats.status === "running"
                    ? "tag--vermilion"
                    : stats.status === "stopping"
                      ? "tag--amber"
                      : stats.status === "done"
                        ? "tag--teal"
                        : stats.status === "stopped"
                          ? "tag--amber"
                          : stats.status === "error"
                            ? "tag--danger"
                            : ""
                }`}
              >
                Status: {stats.status}
              </span>
              {stats.last_query && (
                <span style={{ fontSize: "0.88rem" }}>
                  Query: <strong>{stats.last_query}</strong>
                </span>
              )}
              {elapsedSeconds !== null && (
                <span className="mono" style={{ fontSize: "0.78rem", color: "var(--ink-muted)" }}>
                  {elapsedSeconds}s elapsed
                </span>
              )}
            </div>

            <div className="run-stats-inline">
              <span>
                Written: <strong>{stats.leads_written}</strong>
              </span>
              {typeof stats.leads_updated === "number" && stats.leads_updated > 0 && (
                <span>
                  Enriched: <strong>{stats.leads_updated}</strong>
                </span>
              )}
              {typeof stats.external_enriched === "number" && stats.external_enriched > 0 && (
                <span>
                  Web scraped: <strong>{stats.external_enriched}</strong>
                </span>
              )}
              <span>
                Dupes skipped: <strong>{stats.skipped_duplicates}</strong>
              </span>
              <span>
                Errors: <strong>{stats.errors}</strong>
              </span>
              {stats.sheets_enabled && (
                <span>
                  Sheets:{" "}
                  <strong>
                    {stats.sheets_synced ?? 0} synced
                    {typeof stats.sheets_queued === "number" && stats.sheets_queued > 0
                      ? ` (${stats.sheets_queued} queued)`
                      : stats.sheets_status === "sorting"
                        ? " (sorting)"
                        : stats.sheets_status === "done"
                          ? " (sorted)"
                          : ""}
                  </strong>
                </span>
              )}
              {newLeadsDelta !== null && isRunning && (
                <span style={{ color: "var(--accent-teal)" }}>
                  +{newLeadsDelta} new in DB
                </span>
              )}
            </div>
          </div>

          <div className="progress-track" role="progressbar" aria-label="Agent progress" aria-valuetext={stats.status}>
            {isRunning ? (
              <div className="progress-fill progress-fill--indeterminate" />
            ) : (
              <div
                className="progress-fill"
                style={{
                  inlineSize: stats.status === "done" || stats.status === "stopped" ? "100%" : "0%",
                  background:
                    stats.status === "error"
                      ? "var(--accent-danger)"
                      : stats.status === "stopped"
                        ? "var(--accent-amber)"
                        : "var(--accent-teal)",
                }}
              />
            )}
          </div>
        </section>
      )}

      {/* Filter & View Switcher Toolbar */}
      <div className="panel toolbar-strip">
        <div className="toolbar-filters">
          <div className="search-input-wrap">
            <Search size={14} className="search-input-wrap__icon" aria-hidden="true" />
            <label htmlFor="filter-leads" className="visually-hidden">
              Filter leads
            </label>
            <input
              id="filter-leads"
              className="input"
              type="search"
              value={searchFilter}
              onChange={(e) => setSearchFilter(e.target.value)}
              placeholder="Filter name, address, email, phone..."
            />
          </div>

          <label htmlFor="batch-select" className="visually-hidden">
            Filter by query batch
          </label>
          <select
            id="batch-select"
            className="select"
            style={{ inlineSize: "auto", minBlockSize: "34px", paddingBlock: "0.25rem", fontSize: "0.84rem" }}
            value={batchFilter}
            onChange={(e) => setBatchFilter(e.target.value)}
          >
            <option value="all">All query batches ({leads.length})</option>
            {queryBatches.map((q) => (
              <option key={q} value={q}>
                {q}
              </option>
            ))}
          </select>

          <button
            type="button"
            className={`chip-btn ${onlyEmail ? "chip-btn--active" : ""}`}
            aria-pressed={onlyEmail}
            onClick={() => setOnlyEmail((v) => !v)}
          >
            Has Email
          </button>
          <button
            type="button"
            className={`chip-btn ${onlyWebsite ? "chip-btn--active" : ""}`}
            aria-pressed={onlyWebsite}
            onClick={() => setOnlyWebsite((v) => !v)}
          >
            Has Website
          </button>
          <button
            type="button"
            className={`chip-btn ${onlyPhone ? "chip-btn--active" : ""}`}
            aria-pressed={onlyPhone}
            onClick={() => setOnlyPhone((v) => !v)}
          >
            Has Phone
          </button>
          <button
            type="button"
            className={`chip-btn ${onlyRated ? "chip-btn--active" : ""}`}
            aria-pressed={onlyRated}
            onClick={() => setOnlyRated((v) => !v)}
          >
            Has Rating
          </button>
          <button
            type="button"
            className={`chip-btn ${onlyGeocoded ? "chip-btn--active" : ""}`}
            aria-pressed={onlyGeocoded}
            onClick={() => setOnlyGeocoded((v) => !v)}
          >
            Geocoded
          </button>

          {hasActiveFilters && (
            <button
              type="button"
              className="btn btn--sm btn--ghost"
              onClick={handleClearFilters}
            >
              Reset filters
            </button>
          )}
        </div>

        <div className="segmented" role="group" aria-label="Workspace view mode">
          <button
            type="button"
            className="segmented__btn"
            aria-pressed={viewMode === "split"}
            onClick={() => setViewMode("split")}
          >
            <Columns2 size={13} aria-hidden="true" />
            <span>Split</span>
          </button>
          <button
            type="button"
            className="segmented__btn"
            aria-pressed={viewMode === "map"}
            onClick={() => setViewMode("map")}
          >
            <MapIcon size={13} aria-hidden="true" />
            <span>Map</span>
          </button>
          <button
            type="button"
            className="segmented__btn"
            aria-pressed={viewMode === "table"}
            onClick={() => setViewMode("table")}
          >
            <Table2 size={13} aria-hidden="true" />
            <span>Table</span>
          </button>
        </div>
      </div>

      {/* Empty States or Main Split Stage */}
      {!loadingLeads && leads.length === 0 ? (
        <div className="panel state-box">
          <h2 className="state-box__title">No leads indexed in SQLite yet</h2>
          <p className="state-box__text">
            Run an OpenStreetMap discovery query above—or click one of the starter queries below—to fetch raw places, normalize them via Ollama, scrape websites for emails, and plot every location here.
          </p>
          <div style={{ display: "flex", flexWrap: "wrap", gap: "0.5rem", justifyContent: "center", marginBlockStart: "0.35rem" }}>
            {settings.savedPresets.slice(0, 3).map((preset) => (
              <button
                key={preset}
                type="button"
                className="btn btn--secondary btn--sm"
                onClick={() => {
                  setQueryInput(preset);
                  void onRunAgent(preset);
                }}
                disabled={isRunning}
              >
                <Play size={13} aria-hidden="true" />
                <span>Run &ldquo;{preset}&rdquo;</span>
              </button>
            ))}
          </div>
        </div>
      ) : !loadingLeads && filteredLeads.length === 0 ? (
        <div className="panel state-box">
          <h2 className="state-box__title">No leads match your current filters</h2>
          <p className="state-box__text">
            {leads.length} total leads exist in the database, but none matched your active search or attribute filters.
          </p>
          <button type="button" className="btn btn--secondary btn--sm" onClick={handleClearFilters}>
            Reset All Filters
          </button>
        </div>
      ) : (
        <div className={`workspace-stage workspace-stage--${viewMode}`}>
          {viewMode !== "table" && (
            <LeadMap
              leads={filteredLeads}
              selectedUuid={selectedUuid}
              onSelectLead={onSelectLead}
              resolvedTheme={resolvedTheme}
              loading={loadingLeads}
            />
          )}
          {viewMode !== "map" && (
            <LeadsTable
              leads={filteredLeads}
              selectedUuid={selectedUuid}
              onSelectLead={onSelectLead}
              density={settings.tableDensity}
              loading={loadingLeads}
            />
          )}
        </div>
      )}
    </div>
  );
}
