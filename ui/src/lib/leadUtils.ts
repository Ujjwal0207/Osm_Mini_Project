import type { Lead } from "../types/lead";

export interface LeadCompleteness {
  score: number;
  filled: number;
  total: number;
  fields: Array<{ key: string; label: string; present: boolean }>;
}

export function getLeadCompleteness(lead: Lead): LeadCompleteness {
  const fields = [
    { key: "name", label: "Business name", present: Boolean(lead.name.trim()) },
    { key: "address", label: "Street address", present: Boolean(lead.address.trim()) },
    { key: "phone", label: "Phone number", present: Boolean(lead.phone.trim()) },
    { key: "website", label: "Website URL", present: Boolean(lead.website.trim()) },
    { key: "email", label: "Contact email", present: Boolean(lead.email.trim()) },
    { key: "rating", label: "Rating", present: lead.rating !== null },
    {
      key: "coords",
      label: "Geo coordinates",
      present: lead.lat !== null && lead.lon !== null,
    },
  ];
  const filled = fields.filter((f) => f.present).length;
  return {
    score: Math.round((filled / fields.length) * 100),
    filled,
    total: fields.length,
    fields,
  };
}

export interface DuplicateGroup {
  key: string;
  leads: Lead[];
}

export function getDuplicateEmailGroups(leads: Lead[]): DuplicateGroup[] {
  const byEmail = new Map<string, Lead[]>();
  for (const lead of leads) {
    const email = lead.email.trim().toLowerCase();
    if (!email) continue;
    const list = byEmail.get(email) ?? [];
    list.push(lead);
    byEmail.set(email, list);
  }
  return Array.from(byEmail.entries())
    .filter(([, list]) => list.length > 1)
    .map(([key, list]) => ({ key, leads: list }))
    .sort((a, b) => b.leads.length - a.leads.length);
}

export function getDuplicateNameGroups(leads: Lead[]): DuplicateGroup[] {
  const byName = new Map<string, Lead[]>();
  for (const lead of leads) {
    const name = lead.name.trim().toLowerCase();
    if (!name) continue;
    const list = byName.get(name) ?? [];
    list.push(lead);
    byName.set(name, list);
  }
  return Array.from(byName.entries())
    .filter(([, list]) => list.length > 1)
    .map(([key, list]) => ({ key, leads: list }))
    .sort((a, b) => b.leads.length - a.leads.length);
}

export interface QueryBatchSummary {
  query: string;
  count: number;
  withEmail: number;
  withPhone: number;
  withWebsite: number;
  geocoded: number;
  latestAt: string;
}

export function getQueryBatches(leads: Lead[]): QueryBatchSummary[] {
  const map = new Map<string, QueryBatchSummary>();
  for (const lead of leads) {
    const key = lead.query.trim() || "(untagged)";
    const existing = map.get(key) ?? {
      query: key,
      count: 0,
      withEmail: 0,
      withPhone: 0,
      withWebsite: 0,
      geocoded: 0,
      latestAt: lead.created_at,
    };
    existing.count += 1;
    if (lead.email.trim()) existing.withEmail += 1;
    if (lead.phone.trim()) existing.withPhone += 1;
    if (lead.website.trim()) existing.withWebsite += 1;
    if (lead.lat !== null && lead.lon !== null) existing.geocoded += 1;
    if (lead.created_at > existing.latestAt) existing.latestAt = lead.created_at;
    map.set(key, existing);
  }
  return Array.from(map.values()).sort((a, b) =>
    b.latestAt.localeCompare(a.latestAt),
  );
}

export function formatRelativeTime(isoString: string): string {
  if (!isoString) return "—";
  const time = Date.parse(isoString);
  if (Number.isNaN(time)) return isoString;
  const diffSec = Math.round((Date.now() - time) / 1000);
  if (diffSec < 60) return "just now";
  const diffMin = Math.round(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDays = Math.round(diffHr / 24);
  if (diffDays < 30) return `${diffDays}d ago`;
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(new Date(time));
}

export function formatCoordinates(lat: number | null, lon: number | null): string {
  if (lat === null || lon === null) return "—";
  return `${lat.toFixed(4)}, ${lon.toFixed(4)}`;
}

function escapeCsvCell(value: unknown): string {
  const str = value === null || value === undefined ? "" : String(value);
  const needsQuote = /[",\n\r]/.test(str);
  const safe = str.replace(/"/g, '""');
  return needsQuote ? `"${safe}"` : safe;
}

export function leadsToCsv(leads: Lead[]): string {
  const headers = [
    "uuid",
    "name",
    "category",
    "address",
    "phone",
    "website",
    "email",
    "rating",
    "review_count",
    "open_hours",
    "lat",
    "lon",
    "source",
    "quality_score",
    "query",
    "created_at",
  ];
  const rows = leads.map((lead) =>
    [
      lead.uuid,
      lead.name,
      lead.category,
      lead.address,
      lead.phone,
      lead.website,
      lead.email,
      lead.rating ?? "",
      lead.review_count ?? "",
      lead.open_hours,
      lead.lat ?? "",
      lead.lon ?? "",
      lead.source,
      lead.quality_score,
      lead.query,
      lead.created_at,
    ]
      .map(escapeCsvCell)
      .join(","),
  );
  return [headers.join(","), ...rows].join("\n");
}

export function leadsToGeoJson(leads: Lead[]): string {
  const features = leads
    .filter((l) => l.lat !== null && l.lon !== null)
    .map((l) => ({
      type: "Feature",
      geometry: {
        type: "Point",
        coordinates: [l.lon, l.lat],
      },
      properties: {
        uuid: l.uuid,
        name: l.name,
        category: l.category,
        address: l.address,
        phone: l.phone,
        website: l.website,
        email: l.email,
        rating: l.rating,
        review_count: l.review_count,
        open_hours: l.open_hours,
        source: l.source,
        quality_score: l.quality_score,
        query: l.query,
        created_at: l.created_at,
      },
    }));

  return JSON.stringify(
    {
      type: "FeatureCollection",
      features,
    },
    null,
    2,
  );
}

export function triggerFileDownload(content: string, filename: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
