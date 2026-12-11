import { useEffect, useMemo, useRef } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { LocateFixed, MapPin } from "lucide-react";
import type { Lead } from "../types/lead";

interface LeadMapProps {
  leads: Lead[];
  selectedUuid: string | null;
  onSelectLead: (lead: Lead) => void;
  resolvedTheme: "light" | "dark";
  loading?: boolean;
}

export function LeadMap({
  leads,
  selectedUuid,
  onSelectLead,
  resolvedTheme,
  loading = false,
}: LeadMapProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const tileLayerRef = useRef<L.TileLayer | null>(null);
  const markersLayerRef = useRef<L.LayerGroup | null>(null);

  const geoLeads = useMemo(
    () =>
      leads.filter(
        (l): l is Lead & { lat: number; lon: number } =>
          typeof l.lat === "number" &&
          Number.isFinite(l.lat) &&
          typeof l.lon === "number" &&
          Number.isFinite(l.lon),
      ),
    [leads],
  );

  // Initialize Leaflet map once
  useEffect(() => {
    const el = containerRef.current;
    if (!el || mapRef.current) return;

    const map = L.map(el, {
      center: [52.52, 13.405],
      zoom: 4,
      zoomControl: true,
      attributionControl: true,
    });

    const markersLayer = L.layerGroup().addTo(map);
    mapRef.current = map;
    markersLayerRef.current = markersLayer;

    return () => {
      map.remove();
      mapRef.current = null;
      tileLayerRef.current = null;
      markersLayerRef.current = null;
    };
  }, []);

  // Swap map tiles when light/dark theme changes
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (tileLayerRef.current) {
      map.removeLayer(tileLayerRef.current);
    }

    const layer = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution:
        '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      maxZoom: 19,
      className: resolvedTheme === "dark" ? "osm-tiles-dark" : "",
    });
    layer.addTo(map);
    tileLayerRef.current = layer;
  }, [resolvedTheme]);

  // Render markers whenever geoLeads or selectedUuid changes
  useEffect(() => {
    const map = mapRef.current;
    const layer = markersLayerRef.current;
    if (!map || !layer) return;

    layer.clearLayers();

    if (geoLeads.length === 0) return;

    const bounds = L.latLngBounds([]);
    for (const lead of geoLeads) {
      const isSelected = lead.uuid === selectedUuid;
      const hasEmail = Boolean(lead.email.trim());

      const marker = L.circleMarker([lead.lat, lead.lon], {
        radius: isSelected ? 9 : 6,
        weight: isSelected ? 2.5 : 1.5,
        color: isSelected
          ? "#ffffff"
          : resolvedTheme === "dark"
            ? "#101413"
            : "#fffdf9",
        fillColor: isSelected
          ? "#c94a29"
          : hasEmail
            ? "#1d6354"
            : "#e46442",
        fillOpacity: isSelected ? 1 : 0.88,
      });

      const ratingLabel =
        lead.rating !== null
          ? ` · ★ ${lead.rating.toFixed(1)}${lead.review_count !== null ? ` (${lead.review_count})` : ""}`
          : "";
      marker.bindTooltip(
        `<div style="font-family:var(--font-sans);font-size:12px;">
          <strong>${escapeHtml(lead.name)}</strong>${escapeHtml(ratingLabel)}<br/>
          <span style="opacity:0.78">${escapeHtml(lead.phone || lead.address || lead.query || "Lead")}</span>
        </div>`,
        { direction: "top", offset: [0, -6] },
      );

      marker.on("click", () => {
        onSelectLead(lead);
      });

      marker.addTo(layer);
      bounds.extend([lead.lat, lead.lon]);
    }

    if (selectedUuid) {
      const selected = geoLeads.find((l) => l.uuid === selectedUuid);
      if (selected) {
        map.panTo([selected.lat, selected.lon], { animate: true });
        return;
      }
    }

    if (bounds.isValid()) {
      map.fitBounds(bounds, { padding: [36, 36], maxZoom: 14 });
    }
  }, [geoLeads, selectedUuid, onSelectLead, resolvedTheme]);

  const handleFitAll = () => {
    const map = mapRef.current;
    if (!map || geoLeads.length === 0) return;
    const bounds = L.latLngBounds(geoLeads.map((l) => [l.lat, l.lon]));
    if (bounds.isValid()) {
      map.fitBounds(bounds, { padding: [36, 36], maxZoom: 14 });
    }
  };

  return (
    <section className="panel map-panel" aria-label="Geospatial lead map">
      <div className="map-panel__header">
        <div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
          <MapPin size={15} aria-hidden="true" style={{ color: "var(--accent-primary)" }} />
          <strong>Cartographic View</strong>
          <span className="tag">{geoLeads.length} pinned</span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
          <span className="tag tag--teal" title="Lead includes verified or scraped email">
            Email
          </span>
          <span className="tag tag--vermilion" title="Lead without email yet">
            OSM Pin
          </span>
          <button
            type="button"
            className="btn btn--sm btn--secondary"
            onClick={handleFitAll}
            disabled={geoLeads.length === 0}
          >
            <LocateFixed size={13} aria-hidden="true" />
            <span>Fit Bounds</span>
          </button>
        </div>
      </div>

      <div style={{ position: "relative" }}>
        <div ref={containerRef} className="map-canvas" />
        {loading && (
          <div
            style={{
              position: "absolute",
              inset: 0,
              zIndex: 5,
              display: "grid",
              placeItems: "center",
              background: "rgba(16, 20, 19, 0.14)",
              pointerEvents: "none",
            }}
          >
            <span className="tag" style={{ background: "var(--bg-surface)", padding: "0.45rem 0.75rem" }}>
              Syncing coordinates...
            </span>
          </div>
        )}
        {!loading && geoLeads.length === 0 && (
          <div
            style={{
              position: "absolute",
              insetBlockEnd: "1rem",
              insetInline: "1rem",
              zIndex: 5,
              padding: "0.65rem 0.85rem",
              borderRadius: "var(--radius-sm)",
              border: "1px solid var(--border-strong)",
              background: "var(--bg-surface)",
              fontSize: "0.82rem",
              color: "var(--ink-secondary)",
            }}
          >
            No geocoded coordinates in the current filter. Run a discovery query to plot OpenStreetMap pins here.
          </div>
        )}
      </div>
    </section>
  );
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}
