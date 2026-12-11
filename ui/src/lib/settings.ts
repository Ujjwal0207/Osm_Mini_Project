import type { WorkspaceSettings } from "../types/lead";

const SETTINGS_KEY = "osm_agentic_workspace_v1";

export const DEFAULT_PRESETS = [
  "cafe in berlin",
  "dentists in San Francisco",
  "pharmacy in london",
  "restaurant in paris",
  "hotel in zurich",
];

export const DEFAULT_SETTINGS: WorkspaceSettings = {
  backendUrl: "/api",
  operatorName: "Lead Ops",
  workspaceLabel: "Primary Discovery",
  defaultCity: "Berlin",
  pollIntervalMs: 2500,
  tableDensity: "comfortable",
  onboardingCompleted: false,
  savedPresets: DEFAULT_PRESETS,
};

export function loadWorkspaceSettings(): WorkspaceSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<WorkspaceSettings>;
    return {
      backendUrl: typeof parsed.backendUrl === "string" && parsed.backendUrl.trim() ? parsed.backendUrl.trim() : "/api",
      operatorName: typeof parsed.operatorName === "string" && parsed.operatorName.trim() ? parsed.operatorName : DEFAULT_SETTINGS.operatorName,
      workspaceLabel: typeof parsed.workspaceLabel === "string" && parsed.workspaceLabel.trim() ? parsed.workspaceLabel : DEFAULT_SETTINGS.workspaceLabel,
      defaultCity: typeof parsed.defaultCity === "string" ? parsed.defaultCity : DEFAULT_SETTINGS.defaultCity,
      pollIntervalMs: typeof parsed.pollIntervalMs === "number" && parsed.pollIntervalMs >= 1000 ? parsed.pollIntervalMs : DEFAULT_SETTINGS.pollIntervalMs,
      tableDensity: parsed.tableDensity === "compact" ? "compact" : "comfortable",
      onboardingCompleted: Boolean(parsed.onboardingCompleted),
      savedPresets: Array.isArray(parsed.savedPresets) && parsed.savedPresets.length > 0
        ? parsed.savedPresets.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
        : DEFAULT_PRESETS,
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveWorkspaceSettings(settings: WorkspaceSettings): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage errors
  }
}

export function resetWorkspaceSettings(): WorkspaceSettings {
  try {
    localStorage.removeItem(SETTINGS_KEY);
  } catch {
    // Ignore storage errors
  }
  return { ...DEFAULT_SETTINGS };
}
