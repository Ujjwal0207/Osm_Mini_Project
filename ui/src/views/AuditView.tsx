import { useMemo, useState } from "react";
import { Download, ExternalLink, Play, RefreshCw } from "lucide-react";
import type { AgentStats, Lead } from "../types/lead";
import {
  formatRelativeTime,
  getDuplicateEmailGroups,
  getDuplicateNameGroups,
  getQueryBatches,
  leadsToCsv,
  leadsToGeoJson,
  triggerFileDownload,
} from "../lib/leadUtils";

interface AuditViewProps {
  leads: Lead[];
  stats: AgentStats | null;
  onRerunQuery: (query: string) => void;
  onFilterInWorkbench: (query: string) => void;
  onSelectLead: (lead: Lead) => void;
  onRefresh: () => Promise<void>;
}

export function AuditView({
  leads,
  stats,
  onRerunQuery,
  onFilterInWorkbench,
  onSelectLead,
  onRefresh,
}: AuditViewProps) {
  const [auditTab, setAuditTab] = useState<"email" | "name">("email");

  const batches = useMemo(() => getQueryBatches(leads), [leads]);
  const dupEmails = useMemo(() => getDuplicateEmailGroups(leads), [leads]);
  const dupNames = useMemo(() => getDuplicateNameGroups(leads), [leads]);

  const metrics = useMemo(() => {
    const total = leads.length;
    const withEmail = leads.filter((l) => Boolean(l.email.trim())).length;
    const withPhone = leads.filter((l) => Boolean(l.phone.trim())).length;
    const withWebsite = leads.filter((l) => Boolean(l.website.trim())).length;
    const withAddress = leads.filter((l) => Boolean(l.address.trim())).length;
    const withRating = leads.filter((l) => l.rating !== null).length;
    const geocoded = leads.filter((l) => l.lat !== null && l.lon !== null).length;

    const pct = (n: number) => (total > 0 ? Math.round((n / total) * 100) : 0);

    return {
      total,
      withEmail,
      withPhone,
      withWebsite,
      withAddress,
      withRating,
      geocoded,
      pctEmail: pct(withEmail),
      pctPhone: pct(withPhone),
      pctWebsite: pct(withWebsite),
      pctAddress: pct(withAddress),
      pctRating: pct(withRating),
      pctGeocoded: pct(geocoded),
    };
  }, [leads]);

  const activeGroups = auditTab === "email" ? dupEmails : dupNames;

  return (
    <div className="workbench">
      <div className="page-bar">
        <div>
          <h1 className="page-bar__title" tabIndex={-1}>
            Runs, Quality &amp; Deduplication Audit
          </h1>
          <p className="page-bar__subtitle">
            Inspect discovery batches, field coverage across SQLite records, semantic overlap groups, and export formats.
          </p>
        </div>

        <button
          type="button"
          className="btn btn--secondary btn--sm"
          onClick={() => void onRefresh()}
        >
          <RefreshCw size={14} aria-hidden="true" />
          <span>Refresh Audit</span>
        </button>
      </div>

      {/* Real KPI Summary */}
      <section className="grid-4" aria-label="Database quality summary">
        <div className="panel metric-tile">
          <div className="metric-tile__label">Total Indexed Leads</div>
          <div className="metric-tile__value">{metrics.total}</div>
          <div className="metric-tile__sub">{batches.length} discovery query batches</div>
        </div>
        <div className="panel metric-tile">
          <div className="metric-tile__label">Email Coverage</div>
          <div className="metric-tile__value">{metrics.pctEmail}%</div>
          <div className="metric-tile__sub">{metrics.withEmail} leads with email</div>
        </div>
        <div className="panel metric-tile">
          <div className="metric-tile__label">Geocoded Pins</div>
          <div className="metric-tile__value">{metrics.pctGeocoded}%</div>
          <div className="metric-tile__sub">{metrics.geocoded} with lat/lon coordinates</div>
        </div>
        <div className="panel metric-tile">
          <div className="metric-tile__label">Last Run Dedup Skipped</div>
          <div className="metric-tile__value">{stats?.skipped_duplicates ?? 0}</div>
          <div className="metric-tile__sub">FAISS cosine gate (&gt; 0.85)</div>
        </div>
      </section>

      {/* Field Completeness + Export Studio */}
      <div className="grid-2">
        <section className="panel" style={{ padding: "1.1rem", display: "flex", flexDirection: "column", gap: "0.85rem" }}>
          <div>
            <h2 style={{ margin: 0, fontSize: "1.05rem" }}>Field Completeness Breakdown</h2>
            <p style={{ margin: "0.2rem 0 0", fontSize: "0.83rem", color: "var(--ink-secondary)" }}>
              Populated rate across all {metrics.total} records stored in SQLite.
            </p>
          </div>
          {[
            { label: "Street Address", count: metrics.withAddress, pct: metrics.pctAddress },
            { label: "Geo Coordinates (Lat / Lon)", count: metrics.geocoded, pct: metrics.pctGeocoded },
            { label: "Phone Number (Maps / OSM / Scraped)", count: metrics.withPhone, pct: metrics.pctPhone },
            { label: "Website URL", count: metrics.withWebsite, pct: metrics.pctWebsite },
            { label: "Email Address (OSM or Scraped)", count: metrics.withEmail, pct: metrics.pctEmail },
            { label: "Rating & Reviews", count: metrics.withRating, pct: metrics.pctRating },
          ].map((row) => (
            <div key={row.label} style={{ display: "flex", flexDirection: "column", gap: "0.3rem" }}>
              <div style={{ display: "flex", justifyContent: "space-between", fontSize: "0.84rem" }}>
                <span>{row.label}</span>
                <span className="mono" style={{ color: "var(--ink-secondary)" }}>
                  {row.count} ({row.pct}%)
                </span>
              </div>
              <div className="progress-track">
                <div className="progress-fill" style={{ inlineSize: `${row.pct}%` }} />
              </div>
            </div>
          ))}
        </section>

        <section className="panel" style={{ padding: "1.1rem", display: "flex", flexDirection: "column", justifyContent: "space-between", gap: "1rem" }}>
          <div>
            <h2 style={{ margin: 0, fontSize: "1.05rem" }}>Export Studio</h2>
            <p style={{ margin: "0.2rem 0 0", fontSize: "0.83rem", color: "var(--ink-secondary)" }}>
              Export your full SQLite dataset in spreadsheet, structured API, or GIS mapping formats.
            </p>
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: "0.6rem" }}>
            <div className="spec-cell" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.75rem" }}>
              <div>
                <div style={{ fontWeight: 600, fontSize: "0.9rem" }}>CSV Spreadsheet</div>
                <div style={{ fontSize: "0.78rem", color: "var(--ink-muted)" }}>
                  16 columns matching SQLite &amp; Google Sheets schema ({metrics.total} rows)
                </div>
              </div>
              <button
                type="button"
                className="btn btn--sm btn--secondary"
                disabled={metrics.total === 0}
                onClick={() =>
                  triggerFileDownload(leadsToCsv(leads), "osm_agentic_leads.csv", "text/csv;charset=utf-8")
                }
              >
                <Download size={13} aria-hidden="true" />
                <span>Download CSV</span>
              </button>
            </div>

            <div className="spec-cell" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.75rem" }}>
              <div>
                <div style={{ fontWeight: 600, fontSize: "0.9rem" }}>JSON Records</div>
                <div style={{ fontSize: "0.78rem", color: "var(--ink-muted)" }}>
                  Full normalized lead objects with UUIDs &amp; timestamps
                </div>
              </div>
              <button
                type="button"
                className="btn btn--sm btn--secondary"
                disabled={metrics.total === 0}
                onClick={() =>
                  triggerFileDownload(
                    JSON.stringify(leads, null, 2),
                    "osm_agentic_leads.json",
                    "application/json;charset=utf-8",
                  )
                }
              >
                <Download size={13} aria-hidden="true" />
                <span>Download JSON</span>
              </button>
            </div>

            <div className="spec-cell" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.75rem" }}>
              <div>
                <div style={{ fontWeight: 600, fontSize: "0.9rem" }}>GeoJSON FeatureCollection</div>
                <div style={{ fontSize: "0.78rem", color: "var(--ink-muted)" }}>
                  Point geometries for QGIS, Mapbox &amp; GIS tools ({metrics.geocoded} features)
                </div>
              </div>
              <button
                type="button"
                className="btn btn--sm btn--secondary"
                disabled={metrics.geocoded === 0}
                onClick={() =>
                  triggerFileDownload(
                    leadsToGeoJson(leads),
                    "osm_agentic_leads.geojson",
                    "application/geo+json;charset=utf-8",
                  )
                }
              >
                <Download size={13} aria-hidden="true" />
                <span>Download GeoJSON</span>
              </button>
            </div>
          </div>
        </section>
      </div>

      {/* Query Batches Ledger */}
      <section className="panel table-panel" aria-labelledby="batches-title">
        <div style={{ padding: "0.9rem 1rem", borderBlockEnd: "1px solid var(--border-subtle)", display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "0.5rem" }}>
          <div>
            <h2 id="batches-title" style={{ margin: 0, fontSize: "1.05rem" }}>
              Discovery Query Batches
            </h2>
            <p style={{ margin: "0.15rem 0 0", fontSize: "0.82rem", color: "var(--ink-secondary)" }}>
              Leads grouped by their originating discovery query.
            </p>
          </div>
          <span className="tag">{batches.length} queries</span>
        </div>

        {batches.length === 0 ? (
          <div className="state-box">
            <p className="state-box__text">No discovery batches recorded yet.</p>
          </div>
        ) : (
          <div className="table-wrapper" tabIndex={0} role="region" aria-labelledby="batches-title">
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">Query</th>
                  <th scope="col">Leads</th>
                  <th scope="col">Emails</th>
                  <th scope="col">Phones</th>
                  <th scope="col">Geocoded</th>
                  <th scope="col">Latest</th>
                  <th scope="col">Actions</th>
                </tr>
              </thead>
              <tbody>
                {batches.map((batch) => (
                  <tr key={batch.query} style={{ cursor: "default" }}>
                    <th scope="row">{batch.query}</th>
                    <td data-label="Leads" className="mono">{batch.count}</td>
                    <td data-label="Emails" className="mono">
                      {batch.withEmail} ({Math.round((batch.withEmail / batch.count) * 100)}%)
                    </td>
                    <td data-label="Phones" className="mono">{batch.withPhone}</td>
                    <td data-label="Geocoded" className="mono">{batch.geocoded}</td>
                    <td data-label="Latest" className="mono" style={{ color: "var(--ink-secondary)" }}>
                      {formatRelativeTime(batch.latestAt)}
                    </td>
                    <td data-label="Actions">
                      <div style={{ display: "flex", gap: "0.35rem", flexWrap: "wrap" }}>
                        <button
                          type="button"
                          className="btn btn--sm btn--secondary"
                          onClick={() => onFilterInWorkbench(batch.query)}
                        >
                          <ExternalLink size={12} aria-hidden="true" />
                          <span>Inspect</span>
                        </button>
                        {batch.query !== "(untagged)" && (
                          <button
                            type="button"
                            className="btn btn--sm"
                            onClick={() => onRerunQuery(batch.query)}
                            disabled={stats?.status === "running" || stats?.status === "stopping"}
                          >
                            <Play size={12} aria-hidden="true" />
                            <span>Re-run</span>
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Overlap / Duplicate Groups Audit */}
      <section className="panel" style={{ padding: "1.1rem", display: "flex", flexDirection: "column", gap: "0.9rem" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "0.75rem" }}>
          <div>
            <h2 style={{ margin: 0, fontSize: "1.05rem" }}>Duplicate &amp; Overlap Audit</h2>
            <p style={{ margin: "0.15rem 0 0", fontSize: "0.82rem", color: "var(--ink-secondary)" }}>
              Inspect shared contact emails or identical business names across SQLite records (FAISS similarity runs in-memory per process).
            </p>
          </div>
          <div className="segmented" role="group" aria-label="Duplicate audit mode">
            <button
              type="button"
              className="segmented__btn"
              aria-pressed={auditTab === "email"}
              onClick={() => setAuditTab("email")}
            >
              Shared Emails ({dupEmails.length})
            </button>
            <button
              type="button"
              className="segmented__btn"
              aria-pressed={auditTab === "name"}
              onClick={() => setAuditTab("name")}
            >
              Shared Names ({dupNames.length})
            </button>
          </div>
        </div>

        {activeGroups.length === 0 ? (
          <div className="spec-cell" style={{ color: "var(--ink-secondary)", fontSize: "0.86rem" }}>
            No {auditTab === "email" ? "duplicate email" : "identical name"} groups found across {leads.length} records.
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: "0.65rem" }}>
            {activeGroups.slice(0, 12).map((group) => (
              <div key={group.key} className="spec-cell">
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBlockEnd: "0.45rem" }}>
                  <strong className="mono" style={{ fontSize: "0.84rem" }}>{group.key}</strong>
                  <span className="tag tag--amber">{group.leads.length} records</span>
                </div>
                <div style={{ display: "flex", flexWrap: "wrap", gap: "0.4rem" }}>
                  {group.leads.map((lead) => (
                    <button
                      key={lead.uuid}
                      type="button"
                      className="chip-btn"
                      onClick={() => onSelectLead(lead)}
                    >
                      <span>{lead.name}</span>
                      {lead.address && (
                        <span style={{ color: "var(--ink-muted)" }}>· {lead.address.slice(0, 26)}</span>
                      )}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
