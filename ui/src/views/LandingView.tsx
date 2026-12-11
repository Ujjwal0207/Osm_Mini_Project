import { useMemo, useState } from "react";
import {
  ArrowRight,
  CheckCircle2,
  Database,
  Layers,
  MapPin,
  Play,
  Radar,
  ShieldCheck,
  Terminal,
} from "lucide-react";
import type { AgentStats, ConnectionHealth, Lead, RouteId } from "../types/lead";
import { parseQueryIntent } from "../lib/overpassParser";
import { formatCoordinates } from "../lib/leadUtils";

interface LandingViewProps {
  leads: Lead[];
  stats: AgentStats | null;
  health: ConnectionHealth | null;
  presets: string[];
  onRunAndOpenWorkbench: (query: string) => void;
  onNavigate: (route: RouteId) => void;
  onOpenOnboarding: () => void;
}

const PIPELINE_STAGES = [
  {
    id: "overpass",
    num: "01",
    title: "Overpass Query Parser",
    summary:
      "Parses natural \"X in Y\" and \"X near Y\" intents into Overpass QL area queries, or falls back to case-insensitive name searches with exponential backoff and caching.",
    specs: [
      { label: "Module", value: "app/tools/overpass.py" },
      { label: "Result Cap", value: "Up to 200 OSM elements / run" },
      { label: "Geometry", value: "Nodes, Ways & Relations (out center)" },
      { label: "Resilience", value: "3 retries + 429 rate-limit backoff" },
    ],
  },
  {
    id: "llm",
    num: "02",
    title: "Ollama LLM Normalization",
    summary:
      "Extracts structured OSM tags (addr:*, contact:*, phone, website, coordinates) and optionally normalizes noisy fields via your local or remote Ollama model.",
    specs: [
      { label: "Module", value: "app/agent/planner.py" },
      { label: "Runtime", value: "Ollama /api/generate (async httpx)" },
      { label: "Concurrency", value: "asyncio.Semaphore(10) workers" },
      { label: "Validation", value: "Requires business name; optional fields" },
    ],
  },
  {
    id: "dedup",
    num: "03",
    title: "Email Scraping & FAISS Dedup",
    summary:
      "Normalizes website URLs, scrapes missing emails safely behind an SSRF private-IP guard, and blocks semantic duplicates using MiniLM embeddings + FAISS.",
    specs: [
      { label: "Modules", value: "scraper.py + vector_store.py" },
      { label: "Embedding Model", value: "all-MiniLM-L6-v2 (384-dim)" },
      { label: "Similarity Gate", value: "FAISS IndexFlatIP > 0.85 threshold" },
      { label: "Safety", value: "SSRF IP filter + 2 MB download cap" },
    ],
  },
  {
    id: "storage",
    num: "04",
    title: "SQLite & Google Sheets Sync",
    summary:
      "Persists every unique lead with a UUID and UTC timestamp into WAL-mode SQLite as the source of truth, with optional formula-sanitized Google Sheets export.",
    specs: [
      { label: "Modules", value: "sqlite.py + sheets.py" },
      { label: "Schema", value: "10 columns incl. lat, lon, query" },
      { label: "Security", value: "Spreadsheet formula injection escape" },
      { label: "Exports", value: "Live CSV, JSON & GeoJSON downloads" },
    ],
  },
] as const;

export function LandingView({
  leads,
  stats,
  health,
  presets,
  onRunAndOpenWorkbench,
  onNavigate,
  onOpenOnboarding,
}: LandingViewProps) {
  const [draftQuery, setDraftQuery] = useState(presets[0] || "cafe in berlin");
  const [activeStage, setActiveStage] = useState<string>(PIPELINE_STAGES[0].id);

  const parsed = useMemo(() => parseQueryIntent(draftQuery), [draftQuery]);
  const currentStage =
    PIPELINE_STAGES.find((s) => s.id === activeStage) ?? PIPELINE_STAGES[0];

  const geocodedCount = useMemo(
    () => leads.filter((l) => l.lat !== null && l.lon !== null).length,
    [leads],
  );
  const emailCount = useMemo(
    () => leads.filter((l) => Boolean(l.email.trim())).length,
    [leads],
  );

  const sampleLeads = useMemo(() => leads.slice(0, 3), [leads]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!draftQuery.trim()) return;
    onRunAndOpenWorkbench(draftQuery.trim());
  };

  return (
    <div className="landing">
      {/* Asymmetric Split Stage */}
      <section className="landing-hero" aria-labelledby="hero-heading">
        <div style={{ display: "flex", flexDirection: "column", justifyContent: "space-between" }}>
          <div>
            <div className="landing-eyebrow">
              <Radar size={14} aria-hidden="true" />
              <span>OpenStreetMap · Ollama · FAISS Vector Memory</span>
            </div>

            <h1 id="hero-heading" className="landing-title" tabIndex={-1}>
              Turn raw map nodes into <em>verified</em> business leads.
            </h1>

            <p className="landing-lead">
              An autonomous geospatial prospecting workbench. Query OpenStreetMap with natural location phrases, normalize contacts via Ollama, scrape missing emails, deduplicate semantically with FAISS, and explore every record on an interactive map.
            </p>

            <form className="landing-launcher" onSubmit={handleSubmit}>
              <div className="field" style={{ marginBlockEnd: "0.55rem" }}>
                <label className="field__label" htmlFor="landing-query">
                  Launch a discovery run
                </label>
                <span className="field__hint" id="landing-query-hint">
                  Use <code>&lt;amenity&gt; in &lt;city&gt;</code>, <code>&lt;amenity&gt; near &lt;place&gt;</code>, or a business name.
                </span>
              </div>

              <div className="landing-launcher__row">
                <input
                  id="landing-query"
                  className="input"
                  type="text"
                  required
                  aria-describedby="landing-query-hint"
                  value={draftQuery}
                  onChange={(e) => setDraftQuery(e.target.value)}
                  placeholder="e.g. dentists in San Francisco"
                  autoCorrect="off"
                  spellCheck={false}
                />
                <button type="submit" className="btn btn--primary">
                  <Play size={15} aria-hidden="true" />
                  <span>Run Agent</span>
                </button>
                <button
                  type="button"
                  className="btn btn--secondary"
                  onClick={() => onNavigate("workbench")}
                >
                  <span>Workbench</span>
                  <ArrowRight size={15} aria-hidden="true" />
                </button>
              </div>

              <div className="landing-samples">
                <span className="mono" style={{ fontSize: "0.72rem", color: "var(--ink-muted)" }}>
                  Samples:
                </span>
                {presets.slice(0, 4).map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    className={`chip-btn ${draftQuery === preset ? "chip-btn--active" : ""}`}
                    onClick={() => setDraftQuery(preset)}
                  >
                    {preset}
                  </button>
                ))}
              </div>
            </form>
          </div>

          <div className="landing-telemetry">
            <div>
              <div className="telemetry-stat__label">SQLite Lead Index</div>
              <div className="telemetry-stat__value">
                {health?.ok ? (health.leadCount ?? leads.length) : "Offline"}
              </div>
            </div>
            <div>
              <div className="telemetry-stat__label">Geocoded / Emails</div>
              <div className="telemetry-stat__value">
                {health?.ok ? `${geocodedCount} / ${emailCount}` : "—"}
              </div>
            </div>
            <div>
              <div className="telemetry-stat__label">Pipeline Status</div>
              <div className="telemetry-stat__value" style={{ textTransform: "capitalize" }}>
                {stats?.status ?? (health?.ok ? "idle" : "disconnected")}
              </div>
            </div>
          </div>
        </div>

        {/* Right Column: Live Overpass Parser + Real DB Preview */}
        <aside className="dossier-card" aria-label="Live query compilation preview">
          <div className="dossier-card__header">
            <span style={{ display: "inline-flex", alignItems: "center", gap: "0.4rem" }}>
              <Terminal size={14} aria-hidden="true" style={{ color: "var(--accent-primary)" }} />
              <strong>Overpass Intent Preview</strong>
            </span>
            <span className={`tag ${parsed.mode === "amenity_area" ? "tag--teal" : "tag--amber"}`}>
              {parsed.mode === "amenity_area"
                ? `Area + amenity="${parsed.amenity}"`
                : "Name regex search"}
            </span>
          </div>

          <div className="dossier-card__body">
            <div>
              <div className="telemetry-stat__label" style={{ marginBlockEnd: "0.4rem" }}>
                Generated Overpass QL
              </div>
              <pre className="ql-code">{parsed.overpassPreview}</pre>
            </div>

            <div>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBlockEnd: "0.45rem" }}>
                <span className="telemetry-stat__label">
                  {sampleLeads.length > 0 ? "Latest Indexed Records (Live SQLite)" : "Backend Connection"}
                </span>
                <button
                  type="button"
                  className="btn btn--sm btn--ghost"
                  onClick={() => (health?.ok ? onNavigate("workbench") : onOpenOnboarding())}
                >
                  {health?.ok ? "Inspect All" : "Connect API"}
                </button>
              </div>

              {sampleLeads.length > 0 ? (
                <div className="dossier-leads-preview">
                  {sampleLeads.map((lead) => (
                    <div key={lead.uuid} className="dossier-lead-row">
                      <div style={{ minInlineSize: 0 }}>
                        <div style={{ fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {lead.name}
                        </div>
                        <div style={{ fontSize: "0.75rem", color: "var(--ink-muted)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {lead.email || lead.address || lead.query}
                        </div>
                      </div>
                      <span className="mono" style={{ fontSize: "0.72rem", color: "var(--ink-secondary)", flexShrink: 0 }}>
                        {formatCoordinates(lead.lat, lead.lon)}
                      </span>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="spec-cell" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "0.75rem" }}>
                  <div style={{ fontSize: "0.82rem", color: "var(--ink-secondary)" }}>
                    {health?.ok
                      ? "Database is connected and empty. Run your first query above to populate leads."
                      : "FastAPI backend not detected yet. Start uvicorn on port 8000 or verify URL in Setup."}
                  </div>
                  <Database size={18} style={{ color: "var(--ink-muted)", flexShrink: 0 }} aria-hidden="true" />
                </div>
              )}
            </div>
          </div>
        </aside>
      </section>

      {/* Interactive 4-Stage Pipeline Ledger */}
      <section className="pipeline-section" aria-labelledby="pipeline-heading">
        <div className="section-header">
          <div>
            <div className="section-header__kicker">Architecture &amp; Execution Flow</div>
            <h2 id="pipeline-heading" className="section-header__title">
              Four deterministic stages from map tile to structured record
            </h2>
          </div>
          <button
            type="button"
            className="btn btn--secondary btn--sm"
            onClick={() => onNavigate("audit")}
          >
            <Layers size={14} aria-hidden="true" />
            <span>View Runs &amp; Dedup Audit</span>
          </button>
        </div>

        <div className="pipeline-ledger">
          <div className="pipeline-steps" role="tablist" aria-label="Pipeline stages">
            {PIPELINE_STAGES.map((stage) => (
              <button
                key={stage.id}
                type="button"
                role="tab"
                aria-selected={activeStage === stage.id}
                className="pipeline-step-btn"
                onClick={() => setActiveStage(stage.id)}
              >
                <span className="pipeline-step-num">{stage.num}</span>
                <div>
                  <div style={{ fontWeight: 600, fontSize: "0.94rem" }}>{stage.title}</div>
                  <div style={{ fontSize: "0.8rem", color: "var(--ink-secondary)", marginBlockStart: "0.18rem" }}>
                    {stage.specs[0].value}
                  </div>
                </div>
              </button>
            ))}
          </div>

          <div className="pipeline-detail" role="tabpanel">
            <div>
              <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", marginBlockEnd: "0.6rem" }}>
                <span className="tag tag--vermilion">Stage {currentStage.num}</span>
                <span className="tag">
                  <ShieldCheck size={12} aria-hidden="true" />
                  <span>Production Backend</span>
                </span>
              </div>
              <h3 style={{ margin: "0 0 0.55rem", fontSize: "1.2rem" }}>{currentStage.title}</h3>
              <p style={{ margin: 0, color: "var(--ink-secondary)", lineHeight: 1.6 }}>
                {currentStage.summary}
              </p>
            </div>

            <div className="pipeline-detail__specs">
              {currentStage.specs.map((spec) => (
                <div key={spec.label} className="spec-cell">
                  <div className="spec-cell__label">{spec.label}</div>
                  <div className="spec-cell__value">{spec.value}</div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* Bottom Operational Strip */}
      <section
        className="panel"
        style={{
          padding: "1.25rem 1.4rem",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "1rem",
          flexWrap: "wrap",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "0.9rem" }}>
          <div
            style={{
              inlineSize: "40px",
              blockSize: "40px",
              borderRadius: "var(--radius-sm)",
              background: "var(--accent-teal-soft)",
              color: "var(--accent-teal)",
              display: "grid",
              placeItems: "center",
              flexShrink: 0,
            }}
          >
            <MapPin size={19} aria-hidden="true" />
          </div>
          <div>
            <div style={{ fontWeight: 650 }}>Ready to explore your spatial lead index?</div>
            <div style={{ fontSize: "0.86rem", color: "var(--ink-secondary)" }}>
              Open the interactive map + sortable directory, inspect deduplication groups, or verify your FastAPI connection.
            </div>
          </div>
        </div>
        <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
          <button type="button" className="btn btn--secondary" onClick={onOpenOnboarding}>
            <CheckCircle2 size={15} aria-hidden="true" />
            <span>Workspace Setup</span>
          </button>
          <button type="button" className="btn btn--primary" onClick={() => onNavigate("workbench")}>
            <span>Open Workbench</span>
            <ArrowRight size={15} aria-hidden="true" />
          </button>
        </div>
      </section>
    </div>
  );
}
