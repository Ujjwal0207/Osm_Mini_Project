import { useRef, useState } from "react";
import { CheckCircle2, RefreshCw, Server, X, XCircle } from "lucide-react";
import type { ConnectionHealth, ThemePreference, WorkspaceSettings } from "../types/lead";
import { useModalDialog } from "../lib/useDialogControl";
import { testBackendHealth } from "../lib/api";

interface OnboardingDialogProps {
  open: boolean;
  onClose: () => void;
  settings: WorkspaceSettings;
  themePref: ThemePreference;
  onSave: (nextSettings: WorkspaceSettings, nextTheme: ThemePreference) => void;
}

export function OnboardingDialog({
  open,
  onClose,
  settings,
  themePref,
  onSave,
}: OnboardingDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [draft, setDraft] = useState<WorkspaceSettings>(settings);
  const [draftTheme, setDraftTheme] = useState<ThemePreference>(themePref);
  const [testing, setTesting] = useState(false);
  const [probe, setProbe] = useState<ConnectionHealth | null>(null);

  useModalDialog(dialogRef, open, onClose, true);

  const handleTest = async () => {
    setTesting(true);
    const result = await testBackendHealth(draft.backendUrl);
    setProbe(result);
    setTesting(false);
  };

  const handleFinish = () => {
    onSave({ ...draft, onboardingCompleted: true }, draftTheme);
    onClose();
  };

  return (
    <dialog
      ref={dialogRef}
      closedby="any"
      aria-labelledby="onboarding-title"
      style={{ inlineSize: "min(94dvw, 580px)" }}
    >
      <div className="dialog-head">
        <div>
          <span className="tag tag--vermilion" style={{ marginBlockEnd: "0.3rem" }}>
            Step {step} of 3 · Workspace Setup
          </span>
          <h1 id="onboarding-title">Configure Your Discovery Environment</h1>
        </div>
        <button
          type="button"
          className="btn btn--sm btn--icon btn--ghost"
          onClick={onClose}
          aria-label="Close setup wizard"
        >
          <X size={18} aria-hidden="true" />
        </button>
      </div>

      <div className="dialog-body" style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
        <nav aria-label="Setup steps" style={{ display: "flex", gap: "0.4rem" }}>
          {[
            { id: 1 as const, label: "1. Backend Link" },
            { id: 2 as const, label: "2. Operator Profile" },
            { id: 3 as const, label: "3. Preferences" },
          ].map((item) => (
            <button
              key={item.id}
              type="button"
              className={`chip-btn ${step === item.id ? "chip-btn--active" : ""}`}
              aria-current={step === item.id ? "step" : undefined}
              onClick={() => setStep(item.id)}
            >
              {item.label}
            </button>
          ))}
        </nav>

        {step === 1 && (
          <div style={{ display: "flex", flexDirection: "column", gap: "0.85rem" }}>
            <div className="field">
              <label className="field__label" htmlFor="onb-backend-url">
                FastAPI Backend Endpoint
              </label>
              <span className="field__hint" id="onb-backend-hint">
                Keep <code>/api</code> to route through the built-in proxy (recommended for local &amp; Docker), or point directly to a CORS-enabled URL like <code>http://localhost:8000</code>.
              </span>
              <div style={{ display: "flex", gap: "0.5rem" }}>
                <input
                  id="onb-backend-url"
                  className="input mono"
                  type="text"
                  required
                  aria-describedby="onb-backend-hint"
                  value={draft.backendUrl}
                  onChange={(e) => setDraft({ ...draft, backendUrl: e.target.value })}
                  autoFocus
                />
                <button
                  type="button"
                  className="btn btn--secondary"
                  onClick={handleTest}
                  disabled={testing}
                >
                  <RefreshCw size={14} aria-hidden="true" />
                  <span>{testing ? "Testing..." : "Verify"}</span>
                </button>
              </div>
            </div>

            {probe && (
              <div
                className="panel panel--recessed"
                style={{
                  padding: "0.85rem",
                  borderColor: probe.ok ? "var(--accent-teal)" : "var(--accent-danger)",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", fontWeight: 600 }}>
                  {probe.ok ? (
                    <CheckCircle2 size={16} style={{ color: "var(--accent-teal)" }} aria-hidden="true" />
                  ) : (
                    <XCircle size={16} style={{ color: "var(--accent-danger)" }} aria-hidden="true" />
                  )}
                  <span>
                    {probe.ok
                      ? `Connected in ${probe.latencyMs}ms · ${probe.leadCount} leads in SQLite`
                      : `Connection failed: ${probe.error}`}
                  </span>
                </div>
                {!probe.ok && (
                  <p style={{ margin: "0.45rem 0 0", fontSize: "0.82rem", color: "var(--ink-secondary)" }}>
                    Start the FastAPI service with <code>uvicorn app.main:app --reload --port 8000</code> and retry.
                  </p>
                )}
              </div>
            )}

            <div className="spec-cell">
              <div className="spec-cell__label" style={{ display: "flex", alignItems: "center", gap: "0.35rem" }}>
                <Server size={12} aria-hidden="true" />
                <span>Verified Backend Routes</span>
              </div>
              <div className="mono" style={{ fontSize: "0.78rem", marginBlockStart: "0.3rem", color: "var(--ink-secondary)" }}>
                POST /run?query=… · GET /leads · GET /leads/count · GET /stats
              </div>
            </div>
          </div>
        )}

        {step === 2 && (
          <div style={{ display: "flex", flexDirection: "column", gap: "0.9rem" }}>
            <div className="field">
              <label className="field__label" htmlFor="onb-operator">
                Operator Name
              </label>
              <input
                id="onb-operator"
                className="input"
                type="text"
                required
                value={draft.operatorName}
                onChange={(e) => setDraft({ ...draft, operatorName: e.target.value })}
              />
            </div>

            <div className="field">
              <label className="field__label" htmlFor="onb-workspace">
                Workspace Label
              </label>
              <input
                id="onb-workspace"
                className="input"
                type="text"
                required
                value={draft.workspaceLabel}
                onChange={(e) => setDraft({ ...draft, workspaceLabel: e.target.value })}
              />
            </div>

            <div className="field">
              <label className="field__label" htmlFor="onb-city">
                Default Target City / Region
              </label>
              <span className="field__hint" id="onb-city-hint">
                Used by quick amenity chips in the Discovery Workbench.
              </span>
              <input
                id="onb-city"
                className="input"
                type="text"
                aria-describedby="onb-city-hint"
                value={draft.defaultCity}
                onChange={(e) => setDraft({ ...draft, defaultCity: e.target.value })}
                placeholder="e.g. Berlin, San Francisco, London"
              />
            </div>
          </div>
        )}

        {step === 3 && (
          <div style={{ display: "flex", flexDirection: "column", gap: "0.9rem" }}>
            <div className="field">
              <span className="field__label">Color Scheme</span>
              <div className="segmented" role="group" aria-label="Color scheme">
                {(["system", "light", "dark"] as const).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    className="segmented__btn"
                    aria-pressed={draftTheme === mode}
                    onClick={() => setDraftTheme(mode)}
                  >
                    {mode === "system" ? "System" : mode === "light" ? "Light" : "Dark"}
                  </button>
                ))}
              </div>
            </div>

            <div className="field">
              <label className="field__label" htmlFor="onb-poll">
                Live Polling Interval (during active runs)
              </label>
              <select
                id="onb-poll"
                className="select"
                value={draft.pollIntervalMs}
                onChange={(e) =>
                  setDraft({ ...draft, pollIntervalMs: Number(e.target.value) })
                }
              >
                <option value={1500}>Fast (1.5 seconds)</option>
                <option value={2500}>Balanced (2.5 seconds)</option>
                <option value={5000}>Gentle (5 seconds)</option>
              </select>
            </div>

            <div className="field">
              <span className="field__label">Table Row Density</span>
              <div className="segmented" role="group" aria-label="Table row density">
                <button
                  type="button"
                  className="segmented__btn"
                  aria-pressed={draft.tableDensity === "comfortable"}
                  onClick={() => setDraft({ ...draft, tableDensity: "comfortable" })}
                >
                  Comfortable
                </button>
                <button
                  type="button"
                  className="segmented__btn"
                  aria-pressed={draft.tableDensity === "compact"}
                  onClick={() => setDraft({ ...draft, tableDensity: "compact" })}
                >
                  Compact
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      <div className="dialog-foot" style={{ justifyContent: "space-between" }}>
        <button
          type="button"
          className="btn btn--ghost btn--sm"
          onClick={onClose}
        >
          Skip for now
        </button>
        <div style={{ display: "flex", gap: "0.5rem" }}>
          {step > 1 && (
            <button
              type="button"
              className="btn btn--secondary btn--sm"
              onClick={() => setStep((s) => (s === 3 ? 2 : 1))}
            >
              Back
            </button>
          )}
          {step < 3 ? (
            <button
              type="button"
              className="btn btn--primary btn--sm"
              onClick={() => setStep((s) => (s === 1 ? 2 : 3))}
            >
              Continue
            </button>
          ) : (
            <button
              type="button"
              className="btn btn--primary btn--sm"
              onClick={handleFinish}
            >
              Save Workspace
            </button>
          )}
        </div>
      </div>
    </dialog>
  );
}
