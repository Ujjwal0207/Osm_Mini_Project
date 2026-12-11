import { useRef, useState } from "react";
import {
  Compass,
  Database,
  Menu,
  Moon,
  Search,
  Settings,
  SlidersHorizontal,
  Sun,
  X,
} from "lucide-react";
import type { AgentStats, ConnectionHealth, RouteId } from "../types/lead";
import { useModalDialog } from "../lib/useDialogControl";
import { BrandMark } from "./BrandMark";

interface TopNavProps {
  route: RouteId;
  onNavigate: (route: RouteId) => void;
  stats: AgentStats | null;
  health: ConnectionHealth | null;
  resolvedTheme: "light" | "dark";
  onToggleTheme: () => void;
  onOpenCommand: () => void;
  onOpenOnboarding: () => void;
  workspaceLabel: string;
}

const NAV_ITEMS: Array<{ id: RouteId; label: string; icon: typeof Compass }> = [
  { id: "landing", label: "Overview", icon: Compass },
  { id: "workbench", label: "Workbench", icon: Database },
  { id: "audit", label: "Runs & Audit", icon: SlidersHorizontal },
  { id: "settings", label: "Settings", icon: Settings },
];

export function TopNav({
  route,
  onNavigate,
  stats,
  health,
  resolvedTheme,
  onToggleTheme,
  onOpenCommand,
  onOpenOnboarding,
  workspaceLabel,
}: TopNavProps) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const mobileDialogRef = useRef<HTMLDialogElement>(null);

  useModalDialog(mobileDialogRef, mobileOpen, () => setMobileOpen(false), true);

  const isRunning = stats?.status === "running" || stats?.status === "stopping";
  const isOnline = Boolean(health?.ok);

  const statusLabel =
    stats?.status === "stopping"
      ? "Syncing Sheets"
      : isRunning
        ? "Agent Running"
        : isOnline
          ? `API Ready${health?.latencyMs !== null && health?.latencyMs !== undefined ? ` · ${health.latencyMs}ms` : ""}`
          : "API Offline";

  const dotClass = isRunning
    ? "status-dot status-dot--running"
    : isOnline
      ? "status-dot status-dot--ok"
      : "status-dot status-dot--error";

  const handleMobileNav = (target: RouteId) => {
    setMobileOpen(false);
    onNavigate(target);
  };

  return (
    <header className="top-nav">
      <div className="top-nav__inner">
        <button
          type="button"
          className="brand-btn"
          onClick={() => onNavigate("landing")}
          aria-label="OSM Agentic AI home"
        >
          <BrandMark size={30} />
          <span className="brand-wordmark">
            <span className="brand-wordmark__title">OSM Agentic AI</span>
            <span className="brand-wordmark__sub">{workspaceLabel}</span>
          </span>
        </button>

        <nav className="nav-links" aria-label="Primary">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                className="nav-link"
                aria-current={route === item.id ? "page" : undefined}
                onClick={() => onNavigate(item.id)}
              >
                <Icon size={15} aria-hidden="true" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="nav-actions">
          <button
            type="button"
            className="btn btn--sm btn--secondary nav-desktop-only"
            onClick={onOpenCommand}
            aria-label="Open quick command palette"
          >
            <Search size={14} aria-hidden="true" />
            <span>Quick Launch</span>
            <kbd className="kbd-hint">⌘K</kbd>
          </button>

          <button
            type="button"
            className="status-chip"
            onClick={() => onNavigate("settings")}
            title="Inspect API connection and telemetry"
          >
            <span className={dotClass} aria-hidden="true" />
            <span>{statusLabel}</span>
          </button>

          <button
            type="button"
            className="btn btn--sm btn--ghost nav-desktop-only"
            onClick={onOpenOnboarding}
          >
            Setup
          </button>

          <button
            type="button"
            className="btn btn--sm btn--icon btn--ghost"
            onClick={onToggleTheme}
            aria-label={
              resolvedTheme === "dark"
                ? "Switch to light color scheme"
                : "Switch to dark color scheme"
            }
          >
            {resolvedTheme === "dark" ? (
              <Sun size={16} aria-hidden="true" />
            ) : (
              <Moon size={16} aria-hidden="true" />
            )}
          </button>

          <button
            type="button"
            className="btn btn--sm btn--icon mobile-menu-btn"
            onClick={() => setMobileOpen(true)}
            aria-label="Open navigation menu"
            aria-expanded={mobileOpen}
          >
            <Menu size={17} aria-hidden="true" />
          </button>
        </div>
      </div>

      <dialog
        ref={mobileDialogRef}
        className="drawer-dialog"
        closedby="any"
        aria-labelledby="mobile-nav-title"
      >
        <div className="dialog-head">
          <h1 id="mobile-nav-title">Navigation</h1>
          <button
            type="button"
            className="btn btn--sm btn--icon btn--ghost"
            onClick={() => setMobileOpen(false)}
            aria-label="Close navigation menu"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>
        <div className="dialog-body" style={{ display: "flex", flexDirection: "column", gap: "0.5rem" }}>
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                className="nav-link"
                style={{ justifyContent: "flex-start", inlineSize: "100%" }}
                aria-current={route === item.id ? "page" : undefined}
                onClick={() => handleMobileNav(item.id)}
              >
                <Icon size={16} aria-hidden="true" />
                <span>{item.label}</span>
              </button>
            );
          })}
          <hr style={{ border: 0, borderBlockStart: "1px solid var(--border-subtle)", inlineSize: "100%", marginBlock: "0.5rem" }} />
          <button
            type="button"
            className="btn btn--secondary"
            onClick={() => {
              setMobileOpen(false);
              onOpenCommand();
            }}
          >
            <Search size={15} aria-hidden="true" />
            <span>Quick Launch</span>
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => {
              setMobileOpen(false);
              onOpenOnboarding();
            }}
          >
            Workspace Setup
          </button>
        </div>
      </dialog>
    </header>
  );
}
