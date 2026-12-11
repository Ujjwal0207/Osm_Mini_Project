import { useCallback, useEffect, useRef, useState } from "react";
import type {
  AgentStats,
  ConnectionHealth,
  Lead,
  RouteId,
  ScrapeSource,
  ThemePreference,
  ToastItem,
  WorkspaceSettings,
} from "./types/lead";
import {
  fetchLeads,
  fetchStats,
  stopAgentRun,
  testBackendHealth,
  triggerAgentRun,
} from "./lib/api";
import {
  loadWorkspaceSettings,
  resetWorkspaceSettings,
  saveWorkspaceSettings,
} from "./lib/settings";
import {
  applyThemePreference,
  getResolvedScheme,
  getStoredThemePreference,
  toggleTwoStateTheme,
} from "./lib/theme";
import { TopNav } from "./components/TopNav";
import { LeadInspectorDialog } from "./components/LeadInspectorDialog";
import { OnboardingDialog } from "./components/OnboardingDialog";
import { CommandPalette } from "./components/CommandPalette";
import { ToastHost } from "./components/ToastHost";
import { LandingView } from "./views/LandingView";
import { WorkbenchView } from "./views/WorkbenchView";
import { AuditView } from "./views/AuditView";
import { SettingsView } from "./views/SettingsView";

function routeFromHash(): RouteId {
  const hash = window.location.hash.replace(/^#\/?/, "").toLowerCase();
  if (hash === "workbench") return "workbench";
  if (hash === "audit") return "audit";
  if (hash === "settings") return "settings";
  return "landing";
}

const ROUTE_TITLES: Record<RouteId, string> = {
  landing: "Overview | OSM Agentic AI",
  workbench: "Discovery Workbench | OSM Agentic AI",
  audit: "Runs & Audit | OSM Agentic AI",
  settings: "Settings | OSM Agentic AI",
};

export function App() {
  const [route, setRoute] = useState<RouteId>(() => routeFromHash());
  const [settings, setSettings] = useState<WorkspaceSettings>(() =>
    loadWorkspaceSettings(),
  );
  const [themePref, setThemePref] = useState<ThemePreference>(() =>
    getStoredThemePreference(),
  );
  const [resolvedTheme, setResolvedTheme] = useState<"light" | "dark">(() =>
    getResolvedScheme(),
  );

  const [leads, setLeads] = useState<Lead[]>([]);
  const [loadingLeads, setLoadingLeads] = useState<boolean>(true);
  const [stats, setStats] = useState<AgentStats | null>(null);
  const [health, setHealth] = useState<ConnectionHealth | null>(null);

  const [selectedLead, setSelectedLead] = useState<Lead | null>(null);
  const [onboardingOpen, setOnboardingOpen] = useState<boolean>(false);
  const [commandOpen, setCommandOpen] = useState<boolean>(false);
  const [workbenchQuery, setWorkbenchQuery] = useState<string>("");
  const [workbenchBatchFilter, setWorkbenchBatchFilter] = useState<string>("all");
  const [baselineCount, setBaselineCount] = useState<number | null>(null);
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const prevStatusRef = useRef<string | null>(null);

  const notify = useCallback(
    (tone: ToastItem["tone"], title: string, detail?: string) => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      setToasts((prev) => [...prev.slice(-3), { id, tone, title, detail }]);
      window.setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 4800);
    },
    [],
  );

  // Sync theme with system changes & cross-tab localStorage updates
  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const updateResolved = () => {
      const stored = getStoredThemePreference();
      setThemePref(stored);
      setResolvedTheme(getResolvedScheme(stored));
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key === "color-scheme") {
        applyThemePreference(getStoredThemePreference());
        updateResolved();
      }
    };
    mq.addEventListener("change", updateResolved);
    window.addEventListener("storage", onStorage);
    return () => {
      mq.removeEventListener("change", updateResolved);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  // Sync browser hash navigation
  useEffect(() => {
    const onHashChange = () => {
      const next = routeFromHash();
      setRoute(next);
      document.title = ROUTE_TITLES[next];
    };
    document.title = ROUTE_TITLES[route];
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, [route]);

  // Global Cmd+K / Ctrl+K palette shortcut
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCommandOpen((open) => !open);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const navigate = useCallback((nextRoute: RouteId) => {
    const targetHash = nextRoute === "landing" ? "#/" : `#/${nextRoute}`;
    if (window.location.hash !== targetHash) {
      window.location.hash = targetHash;
    }

    const applyUpdate = () => {
      setRoute(nextRoute);
      document.title = ROUTE_TITLES[nextRoute];
    };

    const focusHeading = () => {
      window.requestAnimationFrame(() => {
        const h1 = document.querySelector<HTMLElement>("main h1[tabindex='-1']");
        h1?.focus({ preventScroll: true });
      });
    };

    if ("startViewTransition" in document && typeof document.startViewTransition === "function") {
      const transition = document.startViewTransition(applyUpdate);
      void transition.finished.finally(focusHeading);
    } else {
      applyUpdate();
      focusHeading();
    }
  }, []);

  const refreshAll = useCallback(
    async (silent = false) => {
      if (!silent) setLoadingLeads(true);
      const probe = await testBackendHealth(settings.backendUrl);
      setHealth(probe);
      if (probe.stats) {
        setStats(probe.stats);
      }
      if (probe.ok) {
        try {
          const rows = await fetchLeads(settings.backendUrl);
          setLeads(rows);
        } catch (err) {
          if (!silent) {
            notify(
              "error",
              "Failed to load leads",
              err instanceof Error ? err.message : undefined,
            );
          }
        }
      }
      if (!silent) setLoadingLeads(false);
    },
    [settings.backendUrl, notify],
  );

  // Initial fetch
  useEffect(() => {
    void refreshAll(false);
  }, [refreshAll]);

  // Live polling while agent is running or draining Sheets
  useEffect(() => {
    const isRunning = stats?.status === "running" || stats?.status === "stopping";
    const interval = isRunning ? settings.pollIntervalMs : 12000;

    const timer = window.setInterval(async () => {
      try {
        const nextStats = await fetchStats(settings.backendUrl);
        setStats(nextStats);
        setHealth((prev) =>
          prev ? { ...prev, ok: true, stats: nextStats, checkedAt: Date.now() } : prev,
        );

        const prevStatus = prevStatusRef.current;
        prevStatusRef.current = nextStats.status;
        const wasActive = prevStatus === "running" || prevStatus === "stopping";

        if (nextStats.status === "running" || nextStats.status === "stopping") {
          const rows = await fetchLeads(settings.backendUrl);
          setLeads(rows);
        } else if (wasActive && nextStats.status === "done") {
          const rows = await fetchLeads(settings.backendUrl);
          setLeads(rows);
          setBaselineCount(null);
          notify(
            "success",
            "Discovery run complete",
            `${nextStats.leads_written} written · ${nextStats.skipped_duplicates} duplicates skipped`,
          );
        } else if (wasActive && nextStats.status === "stopped") {
          const rows = await fetchLeads(settings.backendUrl);
          setLeads(rows);
          setBaselineCount(null);
          const sheetsNote = nextStats.sheets_enabled
            ? ` · ${nextStats.sheets_synced ?? 0} synced & sorted in Google Sheets`
            : "";
          notify(
            "info",
            "Lead generation stopped",
            `${nextStats.leads_written} leads saved${sheetsNote}`,
          );
        } else if (wasActive && nextStats.status === "error") {
          setBaselineCount(null);
          notify("error", "Agent finished with errors", "Check backend terminal logs for details.");
        }
      } catch {
        // Keep last state silently on background poll failure
      }
    }, interval);

    return () => window.clearInterval(timer);
  }, [stats?.status, settings.backendUrl, settings.pollIntervalMs, notify]);

  const handleRunAgent = useCallback(
    async (query: string, source: ScrapeSource = "hybrid", limit = 60): Promise<boolean> => {
      const clean = query.trim();
      if (!clean) return false;
      setBaselineCount(leads.length);
      try {
        await triggerAgentRun(settings.backendUrl, clean, source, limit);
        prevStatusRef.current = "running";
        setStats((prev) => ({
          status: "running",
          stop_requested: false,
          source,
          last_query: clean,
          started_at: Date.now() / 1000,
          finished_at: null,
          pages_processed: prev?.pages_processed ?? 0,
          leads_written: 0,
          leads_updated: 0,
          skipped_duplicates: 0,
          external_enriched: 0,
          errors: 0,
        }));
        notify("info", "Agent dispatched", `Searching (${source}, max ${limit}) for "${clean}"`);
        return true;
      } catch (err) {
        setBaselineCount(null);
        notify(
          "error",
          "Could not start agent",
          err instanceof Error ? err.message : "Backend request failed",
        );
        return false;
      }
    },
    [leads.length, settings.backendUrl, notify],
  );

  const handleStopAgent = useCallback(async (): Promise<void> => {
    try {
      const res = await stopAgentRun(settings.backendUrl);
      if (res.stats) {
        setStats(res.stats);
      } else {
        setStats((prev) =>
          prev ? { ...prev, status: "stopping", stop_requested: true } : prev,
        );
      }
      prevStatusRef.current = "stopping";
      notify(
        "info",
        "Stopping lead generation",
        "Halting new leads while finishing Google Sheets sync & rating sort.",
      );
    } catch (err) {
      notify(
        "error",
        "Could not stop agent",
        err instanceof Error ? err.message : "Backend request failed",
      );
    }
  }, [settings.backendUrl, notify]);

  const handleRunAndOpenWorkbench = useCallback(
    (query: string) => {
      setWorkbenchQuery(query);
      setWorkbenchBatchFilter("all");
      navigate("workbench");
      void handleRunAgent(query);
    },
    [navigate, handleRunAgent],
  );

  const handleFilterInWorkbench = useCallback(
    (batchQuery: string) => {
      setWorkbenchBatchFilter(batchQuery);
      navigate("workbench");
    },
    [navigate],
  );

  const handleToggleTheme = () => {
    const nextPref = toggleTwoStateTheme();
    setThemePref(nextPref);
    setResolvedTheme(getResolvedScheme(nextPref));
  };

  const handleChangeTheme = (pref: ThemePreference) => {
    applyThemePreference(pref);
    setThemePref(pref);
    setResolvedTheme(getResolvedScheme(pref));
  };

  const handleSaveSettings = (next: WorkspaceSettings) => {
    setSettings(next);
    saveWorkspaceSettings(next);
  };

  const handleResetWorkspace = () => {
    const reset = resetWorkspaceSettings();
    setSettings(reset);
    handleChangeTheme("system");
  };

  return (
    <div className="app-shell">
      <a href="#main-content" className="skip-link visually-hidden">
        Skip to main content
      </a>

      <TopNav
        route={route}
        onNavigate={navigate}
        stats={stats}
        health={health}
        resolvedTheme={resolvedTheme}
        onToggleTheme={handleToggleTheme}
        onOpenCommand={() => setCommandOpen(true)}
        onOpenOnboarding={() => setOnboardingOpen(true)}
        workspaceLabel={settings.workspaceLabel}
      />

      <main id="main-content" className="app-main">
        {route === "landing" && (
          <LandingView
            leads={leads}
            stats={stats}
            health={health}
            presets={settings.savedPresets}
            onRunAndOpenWorkbench={handleRunAndOpenWorkbench}
            onNavigate={navigate}
            onOpenOnboarding={() => setOnboardingOpen(true)}
          />
        )}

        {route === "workbench" && (
          <WorkbenchView
            leads={leads}
            loadingLeads={loadingLeads}
            stats={stats}
            health={health}
            settings={settings}
            resolvedTheme={resolvedTheme}
            initialQuery={workbenchQuery}
            initialBatchFilter={workbenchBatchFilter}
            onRunAgent={handleRunAgent}
            onStopAgent={handleStopAgent}
            onRefresh={() => refreshAll(false)}
            onSelectLead={setSelectedLead}
            selectedUuid={selectedLead?.uuid ?? null}
            onOpenOnboarding={() => setOnboardingOpen(true)}
            baselineCount={baselineCount}
          />
        )}

        {route === "audit" && (
          <AuditView
            leads={leads}
            stats={stats}
            onRerunQuery={handleRunAndOpenWorkbench}
            onFilterInWorkbench={handleFilterInWorkbench}
            onSelectLead={setSelectedLead}
            onRefresh={() => refreshAll(false)}
          />
        )}

        {route === "settings" && (
          <SettingsView
            settings={settings}
            themePref={themePref}
            stats={stats}
            health={health}
            onSaveSettings={handleSaveSettings}
            onChangeTheme={handleChangeTheme}
            onResetWorkspace={handleResetWorkspace}
            onNotify={notify}
          />
        )}
      </main>

      <footer className="app-footer">
        <div className="app-footer__inner">
          <span>
            OSM Agentic AI · Operator: <strong>{settings.operatorName}</strong>
          </span>
          <span className="mono">
            FastAPI ({settings.backendUrl}) · SQLite Source of Truth
          </span>
        </div>
      </footer>

      <LeadInspectorDialog
        lead={selectedLead}
        onClose={() => setSelectedLead(null)}
        onRerunQuery={handleRunAndOpenWorkbench}
      />

      <OnboardingDialog
        open={onboardingOpen}
        onClose={() => setOnboardingOpen(false)}
        settings={settings}
        themePref={themePref}
        onSave={(nextSettings, nextTheme) => {
          handleSaveSettings(nextSettings);
          handleChangeTheme(nextTheme);
          notify("success", "Workspace configured", `Endpoint set to ${nextSettings.backendUrl}`);
          void refreshAll(false);
        }}
      />

      <CommandPalette
        open={commandOpen}
        onClose={() => setCommandOpen(false)}
        presets={settings.savedPresets}
        onNavigate={navigate}
        onRunQuery={handleRunAndOpenWorkbench}
      />

      <ToastHost
        toasts={toasts}
        onDismiss={(id) => setToasts((prev) => prev.filter((t) => t.id !== id))}
      />
    </div>
  );
}

export default App;
