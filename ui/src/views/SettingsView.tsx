import { useState } from "react";
import { CheckCircle2, Plus, RefreshCw, RotateCcw, Trash2, XCircle } from "lucide-react";
import type {
  AgentStats,
  ConnectionHealth,
  ThemePreference,
  WorkspaceSettings,
} from "../types/lead";
import { testBackendHealth } from "../lib/api";
import { getSystemScheme } from "../lib/theme";

interface SettingsViewProps {
  settings: WorkspaceSettings;
  themePref: ThemePreference;
  stats: AgentStats | null;
  health: ConnectionHealth | null;
  onSaveSettings: (next: WorkspaceSettings) => void;
  onChangeTheme: (pref: ThemePreference) => void;
  onResetWorkspace: () => void;
  onNotify: (tone: "info" | "success" | "error", title: string, detail?: string) => void;
}

export function SettingsView({
  settings,
  themePref,
  stats,
  health,
  onSaveSettings,
  onChangeTheme,
  onResetWorkspace,
  onNotify,
}: SettingsViewProps) {
  const [draft, setDraft] = useState<WorkspaceSettings>(settings);
  const [newPreset, setNewPreset] = useState("");
  const [testing, setTesting] = useState(false);
  const [probe, setProbe] = useState<ConnectionHealth | null>(health);

  const systemScheme = getSystemScheme();

  const handleTest = async () => {
    setTesting(true);
    const res = await testBackendHealth(draft.backendUrl);
    setProbe(res);
    setTesting(false);
    if (res.ok) {
      onNotify("success", "Backend reachable", `Responded in ${res.latencyMs}ms`);
    } else {
      onNotify("error", "Connection failed", res.error);
    }
  };

  const handleSaveProfile = (e: React.FormEvent) => {
    e.preventDefault();
    onSaveSettings(draft);
    onNotify("success", "Settings saved", "Workspace preferences updated locally.");
  };

  const handleAddPreset = () => {
    const clean = newPreset.trim();
    if (!clean) return;
    if (draft.savedPresets.includes(clean)) {
      setNewPreset("");
      return;
    }
    const next = { ...draft, savedPresets: [...draft.savedPresets, clean] };
    setDraft(next);
    onSaveSettings(next);
    setNewPreset("");
  };

  const handleRemovePreset = (preset: string) => {
    const next = {
      ...draft,
      savedPresets: draft.savedPresets.filter((p) => p !== preset),
    };
    setDraft(next);
    onSaveSettings(next);
  };

  return (
    <div className="workbench">
      <div className="page-bar">
        <div>
          <h1 className="page-bar__title" tabIndex={-1}>
            Settings &amp; System Diagnostics
          </h1>
          <p className="page-bar__subtitle">
            Manage FastAPI connectivity, appearance preferences, operator metadata, and inspect live backend telemetry.
          </p>
        </div>
      </div>

      <div className="grid-2">
        {/* Backend Endpoint & Diagnostics */}
        <section className="panel" style={{ padding: "1.15rem", display: "flex", flexDirection: "column", gap: "1rem" }}>
          <div>
            <h2 style={{ margin: 0, fontSize: "1.05rem" }}>Backend API Connection</h2>
            <p style={{ margin: "0.2rem 0 0", fontSize: "0.83rem", color: "var(--ink-secondary)" }}>
              Routes requests to your FastAPI service (`/run`, `/leads`, `/leads/count`, `/stats`).
            </p>
          </div>

          <form onSubmit={handleSaveProfile} style={{ display: "flex", flexDirection: "column", gap: "0.85rem" }}>
            <div className="field">
              <label className="field__label" htmlFor="set-backend-url">
                Backend API Base URL
              </label>
              <span className="field__hint" id="set-backend-hint">
                Default <code>/api</code> uses the UI server proxy to <code>BACKEND_URL</code> (supports Docker &amp; local).
              </span>
              <div style={{ display: "flex", gap: "0.5rem" }}>
                <input
                  id="set-backend-url"
                  className="input mono"
                  type="text"
                  required
                  aria-describedby="set-backend-hint"
                  value={draft.backendUrl}
                  onChange={(e) => setDraft({ ...draft, backendUrl: e.target.value })}
                />
                <button
                  type="button"
                  className="btn btn--secondary"
                  onClick={() => void handleTest()}
                  disabled={testing}
                >
                  <RefreshCw size={14} aria-hidden="true" />
                  <span>{testing ? "Testing..." : "Test"}</span>
                </button>
              </div>
            </div>

            {probe && (
              <div
                className="spec-cell"
                style={{
                  borderColor: probe.ok ? "var(--accent-teal)" : "var(--accent-danger)",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: "0.45rem", fontWeight: 600, fontSize: "0.88rem" }}>
                  {probe.ok ? (
                    <CheckCircle2 size={16} style={{ color: "var(--accent-teal)" }} aria-hidden="true" />
                  ) : (
                    <XCircle size={16} style={{ color: "var(--accent-danger)" }} aria-hidden="true" />
                  )}
                  <span>
                    {probe.ok
                      ? `Healthy (${probe.latencyMs ?? 0}ms) · ${probe.leadCount ?? 0} SQLite leads`
                      : `Offline: ${probe.error}`}
                  </span>
                </div>
              </div>
            )}

            <div className="field">
              <label className="field__label" htmlFor="set-poll">
                Active Run Polling Cadence
              </label>
              <select
                id="set-poll"
                className="select"
                value={draft.pollIntervalMs}
                onChange={(e) =>
                  setDraft({ ...draft, pollIntervalMs: Number(e.target.value) })
                }
              >
                <option value={1500}>1.5s (High responsiveness)</option>
                <option value={2500}>2.5s (Balanced)</option>
                <option value={5000}>5.0s (Low overhead)</option>
              </select>
            </div>

            <div style={{ display: "flex", justifyContent: "flex-end" }}>
              <button type="submit" className="btn btn--primary btn--sm">
                Save Connection Settings
              </button>
            </div>
          </form>

          <div>
            <div className="telemetry-stat__label" style={{ marginBlockEnd: "0.35rem" }}>
              Live /stats Payload
            </div>
            <pre className="ql-code">
              {JSON.stringify(stats ?? { status: "unavailable" }, null, 2)}
            </pre>
          </div>
        </section>

        {/* Appearance & Operator Profile */}
        <div style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
          <section className="panel" style={{ padding: "1.15rem", display: "flex", flexDirection: "column", gap: "0.95rem" }}>
            <div>
              <h2 style={{ margin: 0, fontSize: "1.05rem" }}>Appearance &amp; Ergonomics</h2>
              <p style={{ margin: "0.2rem 0 0", fontSize: "0.83rem", color: "var(--ink-secondary)" }}>
                Synced with <code>&lt;meta name=&quot;color-scheme&quot;&gt;</code> and persisted locally.
              </p>
            </div>

            <div className="field">
              <span className="field__label">Color Scheme</span>
              <div className="segmented" role="group" aria-label="Color scheme">
                <button
                  type="button"
                  className="segmented__btn"
                  aria-pressed={themePref === "system"}
                  onClick={() => onChangeTheme("system")}
                >
                  System ({systemScheme})
                </button>
                <button
                  type="button"
                  className="segmented__btn"
                  aria-pressed={themePref === "light"}
                  onClick={() => onChangeTheme("light")}
                >
                  Light
                </button>
                <button
                  type="button"
                  className="segmented__btn"
                  aria-pressed={themePref === "dark"}
                  onClick={() => onChangeTheme("dark")}
                >
                  Dark
                </button>
              </div>
            </div>

            <div className="field">
              <span className="field__label">Lead Table Density</span>
              <div className="segmented" role="group" aria-label="Lead table density">
                <button
                  type="button"
                  className="segmented__btn"
                  aria-pressed={draft.tableDensity === "comfortable"}
                  onClick={() => {
                    const next = { ...draft, tableDensity: "comfortable" as const };
                    setDraft(next);
                    onSaveSettings(next);
                  }}
                >
                  Comfortable
                </button>
                <button
                  type="button"
                  className="segmented__btn"
                  aria-pressed={draft.tableDensity === "compact"}
                  onClick={() => {
                    const next = { ...draft, tableDensity: "compact" as const };
                    setDraft(next);
                    onSaveSettings(next);
                  }}
                >
                  Compact
                </button>
              </div>
            </div>
          </section>

          <section className="panel" style={{ padding: "1.15rem", display: "flex", flexDirection: "column", gap: "0.9rem" }}>
            <h2 style={{ margin: 0, fontSize: "1.05rem" }}>Operator Profile &amp; Presets</h2>

            <form onSubmit={handleSaveProfile} style={{ display: "flex", flexDirection: "column", gap: "0.8rem" }}>
              <div className="grid-2">
                <div className="field">
                  <label className="field__label" htmlFor="set-operator">
                    Operator Name
                  </label>
                  <input
                    id="set-operator"
                    className="input"
                    type="text"
                    required
                    value={draft.operatorName}
                    onChange={(e) => setDraft({ ...draft, operatorName: e.target.value })}
                  />
                </div>
                <div className="field">
                  <label className="field__label" htmlFor="set-workspace">
                    Workspace Label
                  </label>
                  <input
                    id="set-workspace"
                    className="input"
                    type="text"
                    required
                    value={draft.workspaceLabel}
                    onChange={(e) => setDraft({ ...draft, workspaceLabel: e.target.value })}
                  />
                </div>
              </div>

              <div className="field">
                <label className="field__label" htmlFor="set-city">
                  Default City for Quick Amenity Chips
                </label>
                <input
                  id="set-city"
                  className="input"
                  type="text"
                  value={draft.defaultCity}
                  onChange={(e) => setDraft({ ...draft, defaultCity: e.target.value })}
                />
              </div>

              <div style={{ display: "flex", justifyContent: "space-between", gap: "0.5rem", flexWrap: "wrap" }}>
                <button
                  type="button"
                  className="btn btn--sm btn--ghost"
                  onClick={() => {
                    onResetWorkspace();
                    onNotify("info", "Workspace reset", "Local preferences restored to defaults.");
                  }}
                >
                  <RotateCcw size={13} aria-hidden="true" />
                  <span>Reset Defaults</span>
                </button>
                <button type="submit" className="btn btn--sm btn--primary">
                  Save Profile
                </button>
              </div>
            </form>

            <hr style={{ border: 0, borderBlockStart: "1px solid var(--border-subtle)", margin: 0 }} />

            <div className="field">
              <label className="field__label" htmlFor="add-preset">
                Saved Query Presets
              </label>
              <div style={{ display: "flex", gap: "0.45rem" }}>
                <input
                  id="add-preset"
                  className="input"
                  type="text"
                  value={newPreset}
                  onChange={(e) => setNewPreset(e.target.value)}
                  placeholder="e.g. bakery in tokyo"
                />
                <button type="button" className="btn btn--secondary" onClick={handleAddPreset}>
                  <Plus size={14} aria-hidden="true" />
                  <span>Add</span>
                </button>
              </div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: "0.4rem", marginBlockStart: "0.4rem" }}>
                {draft.savedPresets.map((preset) => (
                  <span key={preset} className="tag" style={{ paddingInlineEnd: "0.25rem" }}>
                    <span>{preset}</span>
                    <button
                      type="button"
                      onClick={() => handleRemovePreset(preset)}
                      aria-label={`Remove preset ${preset}`}
                      style={{
                        border: 0,
                        background: "transparent",
                        cursor: "pointer",
                        padding: "0.15rem",
                        display: "inline-flex",
                        color: "var(--ink-muted)",
                      }}
                    >
                      <Trash2 size={11} aria-hidden="true" />
                    </button>
                  </span>
                ))}
              </div>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
