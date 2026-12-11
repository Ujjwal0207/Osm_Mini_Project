export type ScrapeSource = "hybrid" | "gmaps" | "osm";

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
  category: string;
  rating: number | null;
  review_count: number | null;
  open_hours: string;
  source: string;
  place_id: string;
  quality_score: number;
  updated_at: string;
}

export type AgentStatus = "idle" | "running" | "stopping" | "done" | "stopped" | "error";

export interface AgentStats {
  status: AgentStatus;
  stop_requested?: boolean;
  run_id?: string | null;
  source?: string;
  last_query: string | null;
  started_at: number | null;
  finished_at: number | null;
  pages_processed: number;
  gmaps_count?: number;
  osm_count?: number;
  leads_written: number;
  leads_updated?: number;
  skipped_duplicates: number;
  external_enriched?: number;
  errors: number;
  gmaps_status?: string;
  overpass_status?: string;
  sheets_enabled?: boolean;
  sheets_status?: string;
  sheets_queued?: number;
  sheets_synced?: number;
  sheets_errors?: number;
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
