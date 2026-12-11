import { useMemo, useRef, useState } from "react";
import { ArrowRight, Play, Search, X } from "lucide-react";
import type { RouteId } from "../types/lead";
import { useModalDialog } from "../lib/useDialogControl";

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  presets: string[];
  onNavigate: (route: RouteId) => void;
  onRunQuery: (query: string) => void;
}

export function CommandPalette({
  open,
  onClose,
  presets,
  onNavigate,
  onRunQuery,
}: CommandPaletteProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [term, setTerm] = useState("");

  useModalDialog(dialogRef, open, onClose, true);

  const navActions: Array<{ id: RouteId; label: string; hint: string }> = [
    { id: "landing", label: "Go to Overview", hint: "Product intro & live pipeline schematic" },
    { id: "workbench", label: "Go to Discovery Workbench", hint: "Map, lead table, and query runner" },
    { id: "audit", label: "Go to Runs & Dedup Audit", hint: "Query batches, duplicates, exports" },
    { id: "settings", label: "Go to Settings", hint: "Backend URL, theme, operator profile" },
  ];

  const filteredNav = useMemo(() => {
    const q = term.trim().toLowerCase();
    if (!q) return navActions;
    return navActions.filter(
      (n) => n.label.toLowerCase().includes(q) || n.hint.toLowerCase().includes(q),
    );
  }, [term]);

  const filteredPresets = useMemo(() => {
    const q = term.trim().toLowerCase();
    if (!q) return presets;
    return presets.filter((p) => p.toLowerCase().includes(q));
  }, [term, presets]);

  const handleDirectRun = () => {
    const clean = term.trim();
    if (!clean) return;
    onClose();
    onRunQuery(clean);
    setTerm("");
  };

  return (
    <dialog
      ref={dialogRef}
      closedby="any"
      aria-labelledby="cmd-title"
      style={{ inlineSize: "min(94dvw, 540px)" }}
    >
      <div className="dialog-head" style={{ paddingBlock: "0.75rem" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "0.6rem", flex: 1 }}>
          <Search size={16} aria-hidden="true" style={{ color: "var(--ink-muted)" }} />
          <label htmlFor="cmd-input" id="cmd-title" className="visually-hidden">
            Quick launch command or query
          </label>
          <input
            id="cmd-input"
            type="search"
            value={term}
            onChange={(e) => setTerm(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing && term.trim()) {
                handleDirectRun();
              }
            }}
            placeholder="Jump to view or type a query (e.g. cafe in berlin)..."
            autoFocus
            style={{
              border: 0,
              background: "transparent",
              outline: "none",
              inlineSize: "100%",
              fontSize: "0.95rem",
            }}
          />
        </div>
        <button
          type="button"
          className="btn btn--sm btn--icon btn--ghost"
          onClick={onClose}
          aria-label="Close quick launch"
        >
          <X size={16} aria-hidden="true" />
        </button>
      </div>

      <div className="dialog-body" style={{ display: "flex", flexDirection: "column", gap: "1rem", padding: "1rem" }}>
        {term.trim() && (
          <button
            type="button"
            className="btn btn--primary"
            style={{ justifyContent: "space-between", inlineSize: "100%" }}
            onClick={handleDirectRun}
          >
            <span>Run Agent for “{term.trim()}”</span>
            <Play size={14} aria-hidden="true" />
          </button>
        )}

        <div>
          <div className="telemetry-stat__label" style={{ marginBlockEnd: "0.45rem" }}>
            Navigation
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: "0.3rem" }}>
            {filteredNav.map((item) => (
              <button
                key={item.id}
                type="button"
                className="btn btn--ghost"
                style={{ justifyContent: "space-between", inlineSize: "100%", textAlign: "start" }}
                onClick={() => {
                  onClose();
                  onNavigate(item.id);
                }}
              >
                <span>
                  <strong style={{ fontWeight: 600 }}>{item.label}</strong>
                  <span style={{ color: "var(--ink-muted)", marginInlineStart: "0.5rem", fontSize: "0.8rem" }}>
                    {item.hint}
                  </span>
                </span>
                <ArrowRight size={14} aria-hidden="true" />
              </button>
            ))}
          </div>
        </div>

        {filteredPresets.length > 0 && (
          <div>
            <div className="telemetry-stat__label" style={{ marginBlockEnd: "0.45rem" }}>
              Saved Discovery Presets
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: "0.4rem" }}>
              {filteredPresets.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  className="chip-btn"
                  onClick={() => {
                    onClose();
                    onRunQuery(preset);
                  }}
                >
                  <Play size={11} aria-hidden="true" />
                  <span>{preset}</span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </dialog>
  );
}
