import { useRef, useState } from "react";
import {
  Check,
  Copy,
  ExternalLink,
  Globe,
  Mail,
  MapPin,
  Phone,
  Star,
  X,
} from "lucide-react";
import type { Lead } from "../types/lead";
import { useModalDialog } from "../lib/useDialogControl";
import { formatCoordinates, getLeadCompleteness } from "../lib/leadUtils";

interface LeadInspectorDialogProps {
  lead: Lead | null;
  onClose: () => void;
  onRerunQuery?: (query: string) => void;
}

export function LeadInspectorDialog({
  lead,
  onClose,
  onRerunQuery,
}: LeadInspectorDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [showRaw, setShowRaw] = useState(false);

  useModalDialog(dialogRef, Boolean(lead), onClose, true);

  const handleCopy = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey(null), 1500);
    } catch {
      // Clipboard blocked
    }
  };

  const completeness = lead ? getLeadCompleteness(lead) : null;
  const osmUrl =
    lead && lead.lat !== null && lead.lon !== null
      ? `https://www.openstreetmap.org/?mlat=${lead.lat}&mlon=${lead.lon}#map=17/${lead.lat}/${lead.lon}`
      : null;

  return (
    <dialog
      ref={dialogRef}
      className="drawer-dialog"
      closedby="any"
      aria-labelledby="inspector-title"
    >
      {lead && completeness && (
        <>
          <div className="dialog-head">
            <div style={{ minInlineSize: 0 }}>
              <div style={{ display: "flex", alignItems: "center", gap: "0.45rem", flexWrap: "wrap", marginBlockEnd: "0.3rem" }}>
                <span className="tag tag--vermilion">Lead Dossier</span>
                {lead.category && <span className="tag tag--teal">{lead.category}</span>}
                {lead.source && (
                  <span className="tag">
                    {lead.source === "google_maps" ? "Google Maps" : lead.source === "hybrid" ? "Hybrid (Maps + OSM)" : "OpenStreetMap"}
                  </span>
                )}
                {lead.query && <span className="tag">{lead.query}</span>}
              </div>
              <h1 id="inspector-title" style={{ wordBreak: "break-word" }}>
                {lead.name}
              </h1>
            </div>
            <button
              type="button"
              className="btn btn--sm btn--icon btn--ghost"
              onClick={onClose}
              aria-label="Close lead inspector"
              autoFocus
            >
              <X size={18} aria-hidden="true" />
            </button>
          </div>

          <div className="dialog-body" style={{ display: "flex", flexDirection: "column", gap: "1.15rem" }}>
            {/* Completeness Breakdown */}
            <div className="panel panel--recessed" style={{ padding: "0.9rem" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBlockEnd: "0.55rem" }}>
                <span style={{ fontSize: "0.82rem", fontWeight: 600 }}>Enrichment Completeness</span>
                <span className="mono" style={{ fontSize: "0.82rem", color: "var(--accent-teal)" }}>
                  {completeness.filled}/{completeness.total} fields ({completeness.score}%)
                </span>
              </div>
              <div className="progress-track" style={{ blockSize: "6px", marginBlockEnd: "0.7rem" }}>
                <div className="progress-fill" style={{ inlineSize: `${completeness.score}%` }} />
              </div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: "0.35rem" }}>
                {completeness.fields.map((f) => (
                  <span
                    key={f.key}
                    className={`tag ${f.present ? "tag--teal" : ""}`}
                    style={{ opacity: f.present ? 1 : 0.6 }}
                  >
                    {f.label}
                  </span>
                ))}
              </div>
            </div>

            {/* Contact Actions */}
            <div style={{ display: "flex", flexDirection: "column", gap: "0.65rem" }}>
              <div className="telemetry-stat__label">Contact & Location</div>

              <div className="spec-cell">
                <div className="spec-cell__label">Street Address</div>
                <div style={{ marginBlockStart: "0.25rem", fontSize: "0.9rem" }}>
                  {lead.address || <span style={{ color: "var(--ink-muted)" }}>Not present in OSM tags</span>}
                </div>
              </div>

              <div className="spec-cell" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.5rem" }}>
                <div>
                  <div className="spec-cell__label">Rating &amp; Reviews</div>
                  <div className="mono" style={{ marginBlockStart: "0.25rem", fontSize: "0.88rem", display: "flex", alignItems: "center", gap: "0.35rem" }}>
                    {lead.rating !== null ? (
                      <>
                        <Star size={14} aria-hidden="true" style={{ color: "#e59a1a", fill: "#e59a1a" }} />
                        <strong>{lead.rating.toFixed(1)}</strong>
                        {lead.review_count !== null && (
                          <span style={{ color: "var(--ink-secondary)" }}>({lead.review_count} reviews)</span>
                        )}
                      </>
                    ) : (
                      <span style={{ color: "var(--ink-muted)" }}>Not rated</span>
                    )}
                  </div>
                </div>
                {lead.open_hours && (
                  <div style={{ textAlign: "end", maxInlineSize: "55%" }}>
                    <div className="spec-cell__label">Hours</div>
                    <div style={{ marginBlockStart: "0.2rem", fontSize: "0.78rem", color: "var(--ink-secondary)" }}>
                      {lead.open_hours}
                    </div>
                  </div>
                )}
              </div>

              <div className="spec-cell" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.5rem" }}>
                <div style={{ minInlineSize: 0 }}>
                  <div className="spec-cell__label">Email Address</div>
                  <div style={{ marginBlockStart: "0.25rem", fontSize: "0.9rem", wordBreak: "break-all" }}>
                    {lead.email ? (
                      <a href={`mailto:${lead.email}`} style={{ color: "var(--accent-teal)", fontWeight: 550 }}>
                        {lead.email}
                      </a>
                    ) : (
                      <span style={{ color: "var(--ink-muted)" }}>Not found</span>
                    )}
                  </div>
                </div>
                {lead.email && (
                  <div style={{ display: "flex", gap: "0.35rem", flexShrink: 0 }}>
                    <a className="btn btn--sm btn--secondary" href={`mailto:${lead.email}`}>
                      <Mail size={13} aria-hidden="true" />
                      <span>Email</span>
                    </a>
                    <button
                      type="button"
                      className="btn btn--sm btn--icon"
                      onClick={() => handleCopy("email", lead.email)}
                      aria-label="Copy email address"
                    >
                      {copiedKey === "email" ? <Check size={13} /> : <Copy size={13} />}
                    </button>
                  </div>
                )}
              </div>

              <div className="spec-cell" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.5rem" }}>
                <div>
                  <div className="spec-cell__label">Phone</div>
                  <div className="mono" style={{ marginBlockStart: "0.25rem", fontSize: "0.86rem" }}>
                    {lead.phone || <span style={{ color: "var(--ink-muted)" }}>Not listed</span>}
                  </div>
                </div>
                {lead.phone && (
                  <a className="btn btn--sm btn--secondary" href={`tel:${lead.phone}`}>
                    <Phone size={13} aria-hidden="true" />
                    <span>Call</span>
                  </a>
                )}
              </div>

              <div className="spec-cell" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.5rem" }}>
                <div style={{ minInlineSize: 0 }}>
                  <div className="spec-cell__label">Website</div>
                  <div style={{ marginBlockStart: "0.25rem", fontSize: "0.86rem", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {lead.website ? (
                      <a href={lead.website} target="_blank" rel="noopener noreferrer">
                        {lead.website}
                      </a>
                    ) : (
                      <span style={{ color: "var(--ink-muted)" }}>No website URL</span>
                    )}
                  </div>
                </div>
                {lead.website && (
                  <a
                    className="btn btn--sm btn--secondary"
                    href={lead.website}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    <Globe size={13} aria-hidden="true" />
                    <span>Visit</span>
                  </a>
                )}
              </div>

              <div className="spec-cell" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.5rem" }}>
                <div>
                  <div className="spec-cell__label">Coordinates (WGS84)</div>
                  <div className="mono" style={{ marginBlockStart: "0.25rem", fontSize: "0.85rem" }}>
                    {formatCoordinates(lead.lat, lead.lon)}
                  </div>
                </div>
                {osmUrl && (
                  <a
                    className="btn btn--sm btn--secondary"
                    href={osmUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    <MapPin size={13} aria-hidden="true" />
                    <span>OpenStreetMap</span>
                    <ExternalLink size={12} aria-hidden="true" />
                  </a>
                )}
              </div>
            </div>

            {/* Record Metadata */}
            <div style={{ display: "flex", flexDirection: "column", gap: "0.45rem" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span className="telemetry-stat__label">Record Provenance</span>
                <button
                  type="button"
                  className="btn btn--sm btn--ghost"
                  onClick={() => setShowRaw((v) => !v)}
                >
                  {showRaw ? "Hide Raw JSON" : "View Raw JSON"}
                </button>
              </div>
              <div className="spec-cell" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.5rem" }}>
                <div style={{ minInlineSize: 0 }}>
                  <div className="spec-cell__label">UUID</div>
                  <div className="mono" style={{ fontSize: "0.75rem", wordBreak: "break-all" }}>
                    {lead.uuid}
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn--sm btn--icon"
                  onClick={() => handleCopy("uuid", lead.uuid)}
                  aria-label="Copy lead UUID"
                >
                  {copiedKey === "uuid" ? <Check size={13} /> : <Copy size={13} />}
                </button>
              </div>
              <div className="spec-cell">
                <div className="spec-cell__label">Captured Timestamp (UTC)</div>
                <div className="mono" style={{ fontSize: "0.78rem", marginBlockStart: "0.15rem" }}>
                  {lead.created_at || "—"}
                </div>
              </div>
              {showRaw && (
                <pre className="ql-code">{JSON.stringify(lead, null, 2)}</pre>
              )}
            </div>
          </div>

          <div className="dialog-foot" style={{ justifyContent: "space-between" }}>
            <button
              type="button"
              className="btn btn--sm"
              onClick={() => handleCopy("json", JSON.stringify(lead, null, 2))}
            >
              {copiedKey === "json" ? <Check size={14} /> : <Copy size={14} />}
              <span>{copiedKey === "json" ? "Copied JSON" : "Copy JSON"}</span>
            </button>
            <div style={{ display: "flex", gap: "0.5rem" }}>
              {lead.query && onRerunQuery && (
                <button
                  type="button"
                  className="btn btn--sm btn--secondary"
                  onClick={() => {
                    onRerunQuery(lead.query);
                    onClose();
                  }}
                >
                  Re-run Query
                </button>
              )}
              <button type="button" className="btn btn--sm btn--primary" onClick={onClose}>
                Done
              </button>
            </div>
          </div>
        </>
      )}
    </dialog>
  );
}
