export interface Lead {
  uuid: string;
  name: string;
  address: string;
  phone: string;
  website: string;
  email: string;
  lat: number | null;
  lon: number | null;
  query: string;
  created_at: string;
}

export type AgentStatus = "idle" | "running" | "done" | "error";

export interface AgentStats {
  status: AgentStatus;
  last_query: string | null;
  started_at: number | null;
  finished_at: number | null;
  pages_processed: number;
  leads_written: number;
  skipped_duplicates: number;
  errors: number;
}

export interface ConnectionHealth {
  ok: boolean;
  latencyMs: number | null;
  checkedAt: number;
  stats: AgentStats | null;
  leadCount: number | null;
  error?: string;
}

export interface ParsedQueryIntent {
  mode: "amenity_area" | "name_search";
  amenity: string | null;
  location: string | null;
  pattern: "in" | "near" | "name";
  overpassPreview: string;
}

export type ThemePreference = "system" | "light" | "dark";
export type TableDensity = "comfortable" | "compact";

export interface WorkspaceSettings {
  backendUrl: string;
  operatorName: string;
  workspaceLabel: string;
  defaultCity: string;
  pollIntervalMs: number;
  tableDensity: TableDensity;
  onboardingCompleted: boolean;
  savedPresets: string[];
}

export type RouteId = "landing" | "workbench" | "audit" | "settings";

export interface ToastItem {
  id: string;
  tone: "info" | "success" | "error";
  title: string;
  detail?: string;
}
