import { useMemo, useState } from "react";
import { ArrowDown, ArrowUp, ArrowUpDown, Globe, Mail, MapPin, Phone, Star } from "lucide-react";
import type { Lead, TableDensity } from "../types/lead";
import {
  formatCoordinates,
  formatRelativeTime,
  getLeadCompleteness,
} from "../lib/leadUtils";

type SortColumn = "name" | "address" | "email" | "rating" | "completeness" | "created_at";
type SortDirection = "ascending" | "descending";

interface LeadsTableProps {
  leads: Lead[];
  selectedUuid: string | null;
  onSelectLead: (lead: Lead) => void;
  density: TableDensity;
  loading?: boolean;
}

const collator = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: "base",
});

export function LeadsTable({
  leads,
  selectedUuid,
  onSelectLead,
  density,
  loading = false,
}: LeadsTableProps) {
  const [sortCol, setSortCol] = useState<SortColumn>("created_at");
  const [sortDir, setSortDir] = useState<SortDirection>("descending");
  const [statusMessage, setStatusMessage] = useState("");

  const handleSort = (column: SortColumn, label: string) => {
    const nextDir: SortDirection =
      sortCol === column
        ? sortDir === "ascending"
          ? "descending"
          : "ascending"
        : column === "created_at" || column === "completeness" || column === "rating"
          ? "descending"
          : "ascending";

    setSortCol(column);
    setSortDir(nextDir);
    setStatusMessage(`Sorted by ${label}, ${nextDir}, ${leads.length} rows`);
  };

  const sortedLeads = useMemo(() => {
    const factor = sortDir === "ascending" ? 1 : -1;
    const copy = [...leads];
    copy.sort((a, b) => {
      if (sortCol === "rating") {
        const ra = a.rating ?? -1;
        const rb = b.rating ?? -1;
        return factor * (ra - rb);
      }
      if (sortCol === "completeness") {
        return factor * (getLeadCompleteness(a).score - getLeadCompleteness(b).score);
      }
      if (sortCol === "created_at") {
        const ta = Date.parse(a.created_at) || 0;
        const tb = Date.parse(b.created_at) || 0;
        return factor * (ta - tb);
      }
      return factor * collator.compare(a[sortCol] || "", b[sortCol] || "");
    });
    return copy;
  }, [leads, sortCol, sortDir]);

  const renderSortIcon = (col: SortColumn) => {
    if (sortCol !== col) {
      return <ArrowUpDown size={13} className="sort-icon" aria-hidden="true" />;
    }
    return sortDir === "ascending" ? (
      <ArrowUp size={13} className="sort-icon" aria-hidden="true" />
    ) : (
      <ArrowDown size={13} className="sort-icon" aria-hidden="true" />
    );
  };

  if (loading && leads.length === 0) {
    return (
      <section className="panel table-panel" aria-label="Loading leads">
        <div style={{ padding: "1rem", display: "flex", flexDirection: "column", gap: "0.7rem" }}>
          <div className="skeleton" style={{ blockSize: "24px", inlineSize: "40%" }} />
          {Array.from({ length: 7 }).map((_, i) => (
            <div key={i} className="skeleton" style={{ blockSize: "40px", inlineSize: "100%" }} />
          ))}
        </div>
      </section>
    );
  }

  return (
    <section className={`panel table-panel ${density === "compact" ? "density-compact" : ""}`}>
      <div
        role="status"
        aria-live="polite"
        className="visually-hidden"
      >
        {statusMessage}
      </div>

      <div
        tabIndex={0}
        role="region"
        aria-labelledby="leads-table-caption"
        className="table-wrapper"
      >
        <table className="data-table">
          <caption id="leads-table-caption">
            Discovered OpenStreetMap business leads ({sortedLeads.length} shown). Click any row to inspect full details.
          </caption>
          <thead>
            <tr>
              <th
                scope="col"
                aria-sort={sortCol === "name" ? sortDir : undefined}
              >
                <button
                  type="button"
                  className="sort-btn"
                  aria-description="Sortable"
                  onClick={() => handleSort("name", "Business")}
                >
                  <span>Business</span>
                  {renderSortIcon("name")}
                </button>
              </th>
              <th
                scope="col"
                aria-sort={sortCol === "address" ? sortDir : undefined}
              >
                <button
                  type="button"
                  className="sort-btn"
                  aria-description="Sortable"
                  onClick={() => handleSort("address", "Address")}
                >
                  <span>Address</span>
                  {renderSortIcon("address")}
                </button>
              </th>
              <th
                scope="col"
                aria-sort={sortCol === "email" ? sortDir : undefined}
              >
                <button
                  type="button"
                  className="sort-btn"
                  aria-description="Sortable"
                  onClick={() => handleSort("email", "Contact")}
                >
                  <span>Contact</span>
                  {renderSortIcon("email")}
                </button>
              </th>
              <th
                scope="col"
                aria-sort={sortCol === "rating" ? sortDir : undefined}
              >
                <button
                  type="button"
                  className="sort-btn"
                  aria-description="Sortable"
                  onClick={() => handleSort("rating", "Rating")}
                >
                  <span>Rating</span>
                  {renderSortIcon("rating")}
                </button>
              </th>
              <th scope="col">Coordinates</th>
              <th
                scope="col"
                aria-sort={sortCol === "completeness" ? sortDir : undefined}
              >
                <button
                  type="button"
                  className="sort-btn"
                  aria-description="Sortable"
                  onClick={() => handleSort("completeness", "Quality")}
                >
                  <span>Quality</span>
                  {renderSortIcon("completeness")}
                </button>
              </th>
              <th
                scope="col"
                aria-sort={sortCol === "created_at" ? sortDir : undefined}
              >
                <button
                  type="button"
                  className="sort-btn"
                  aria-description="Sortable"
                  onClick={() => handleSort("created_at", "Captured")}
                >
                  <span>Captured</span>
                  {renderSortIcon("created_at")}
                </button>
              </th>
            </tr>
          </thead>
          <tbody>
            {sortedLeads.map((lead) => {
              const comp = getLeadCompleteness(lead);
              const isSelected = lead.uuid === selectedUuid;
              return (
                <tr
                  key={lead.uuid}
                  className={isSelected ? "row-selected" : undefined}
                  onClick={() => onSelectLead(lead)}
                >
                  <th scope="row">
                    <div style={{ display: "flex", flexDirection: "column", gap: "0.2rem" }}>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onSelectLead(lead);
                        }}
                        style={{
                          border: 0,
                          background: "transparent",
                          padding: 0,
                          textAlign: "start",
                          fontWeight: 600,
                          cursor: "pointer",
                        }}
                      >
                        {lead.name}
                      </button>
                      <div style={{ display: "flex", gap: "0.3rem", flexWrap: "wrap", alignItems: "center" }}>
                        {lead.category && (
                          <span className="tag tag--teal" style={{ fontSize: "0.68rem" }}>
                            {lead.category}
                          </span>
                        )}
                        {lead.source && (
                          <span className="tag" style={{ fontSize: "0.68rem" }}>
                            {lead.source === "google_maps" ? "GMap" : lead.source === "hybrid" ? "Hybrid" : "OSM"}
                          </span>
                        )}
                        {lead.query && (
                          <span className="tag" style={{ fontSize: "0.68rem" }}>
                            {lead.query}
                          </span>
                        )}
                      </div>
                    </div>
                  </th>
                  <td data-label="Address">
                    <div className="cell-truncate" title={lead.address || undefined}>
                      {lead.address || <span style={{ color: "var(--ink-muted)" }}>—</span>}
                    </div>
                  </td>
                  <td data-label="Contact">
                    <div style={{ display: "flex", flexDirection: "column", gap: "0.25rem", fontSize: "0.8rem" }}>
                      {lead.email ? (
                        <span style={{ display: "inline-flex", alignItems: "center", gap: "0.35rem", color: "var(--accent-teal)" }}>
                          <Mail size={12} aria-hidden="true" />
                          <span className="cell-truncate" style={{ maxInlineSize: "175px" }}>{lead.email}</span>
                        </span>
                      ) : (
                        <span style={{ color: "var(--ink-muted)" }}>No email</span>
                      )}
                      <div style={{ display: "flex", gap: "0.45rem", color: "var(--ink-secondary)" }}>
                        {lead.phone && (
                          <span style={{ display: "inline-flex", alignItems: "center", gap: "0.25rem" }}>
                            <Phone size={11} aria-hidden="true" />
                            <span>{lead.phone}</span>
                          </span>
                        )}
                        {lead.website && (
                          <span style={{ display: "inline-flex", alignItems: "center", gap: "0.25rem" }}>
                            <Globe size={11} aria-hidden="true" />
                            <span>Web</span>
                          </span>
                        )}
                      </div>
                    </div>
                  </td>
                  <td data-label="Rating">
                    {lead.rating !== null ? (
                      <span className="mono" style={{ fontSize: "0.8rem", display: "inline-flex", alignItems: "center", gap: "0.25rem", fontWeight: 600 }}>
                        <Star size={12} aria-hidden="true" style={{ color: "#e59a1a", fill: "#e59a1a" }} />
                        <span>{lead.rating.toFixed(1)}</span>
                        {lead.review_count !== null && (
                          <span style={{ color: "var(--ink-muted)", fontWeight: 400 }}>({lead.review_count})</span>
                        )}
                      </span>
                    ) : (
                      <span style={{ color: "var(--ink-muted)" }}>—</span>
                    )}
                  </td>
                  <td data-label="Coordinates">
                    {lead.lat !== null && lead.lon !== null ? (
                      <span className="mono" style={{ fontSize: "0.78rem", display: "inline-flex", alignItems: "center", gap: "0.25rem" }}>
                        <MapPin size={12} aria-hidden="true" style={{ color: "var(--accent-primary)" }} />
                        {formatCoordinates(lead.lat, lead.lon)}
                      </span>
                    ) : (
                      <span style={{ color: "var(--ink-muted)" }}>—</span>
                    )}
                  </td>
                  <td data-label="Quality">
                    <div className="meter" title={`${comp.filled} of ${comp.total} fields populated`}>
                      <div className="meter__track">
                        <div className="meter__fill" style={{ inlineSize: `${comp.score}%` }} />
                      </div>
                      <span>{comp.score}%</span>
                    </div>
                  </td>
                  <td data-label="Captured">
                    <span className="mono" style={{ fontSize: "0.78rem", color: "var(--ink-secondary)" }}>
                      {formatRelativeTime(lead.created_at)}
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
