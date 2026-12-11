import type { ParsedQueryIntent } from "../types/lead";

export const AMENITY_CHIPS = [
  { keyword: "cafe", label: "Cafes", osmTag: "cafe" },
  { keyword: "restaurant", label: "Restaurants", osmTag: "restaurant" },
  { keyword: "dentist", label: "Dentists", osmTag: "dentist" },
  { keyword: "clinic", label: "Clinics", osmTag: "clinic" },
  { keyword: "pharmacy", label: "Pharmacies", osmTag: "pharmacy" },
  { keyword: "hotel", label: "Hotels", osmTag: "hotel" },
  { keyword: "bank", label: "Banks", osmTag: "bank" },
  { keyword: "gym", label: "Fitness & Gyms", osmTag: "gym" },
  { keyword: "school", label: "Schools", osmTag: "school" },
  { keyword: "bar", label: "Bars", osmTag: "bar" },
] as const;

const AMENITY_MAP: Record<string, string> = {
  cafe: "cafe",
  coffee: "cafe",
  restaurant: "restaurant",
  dentist: "dentist",
  dentists: "dentist",
  clinic: "clinic",
  hospital: "hospital",
  pharmacy: "pharmacy",
  shop: "shop",
  store: "shop",
  hotel: "hotel",
  bank: "bank",
  atm: "atm",
  bar: "bar",
  pub: "pub",
  gym: "gym",
  fitness: "gym",
  school: "school",
  university: "university",
  gas: "fuel",
  petrol: "fuel",
  parking: "parking",
};

export function parseQueryIntent(rawQuery: string): ParsedQueryIntent {
  const query = rawQuery.trim();
  const queryLower = query.toLowerCase();

  let pattern: "in" | "near" | "name" = "name";
  let amenityPart = "";
  let location = "";

  if (queryLower.includes(" in ")) {
    const idx = queryLower.indexOf(" in ");
    amenityPart = queryLower.slice(0, idx).trim();
    location = query.slice(idx + 4).trim();
    pattern = "in";
  } else if (queryLower.includes(" near ")) {
    const idx = queryLower.indexOf(" near ");
    amenityPart = queryLower.slice(0, idx).trim();
    location = query.slice(idx + 6).trim();
    pattern = "near";
  }

  if (pattern !== "name" && location) {
    let matchedAmenity: string | null = null;
    for (const [key, value] of Object.entries(AMENITY_MAP)) {
      if (amenityPart.includes(key)) {
        matchedAmenity = value;
        break;
      }
    }

    if (matchedAmenity) {
      const safeLoc = location.replace(/"/g, '\\"');
      return {
        mode: "amenity_area",
        amenity: matchedAmenity,
        location,
        pattern,
        overpassPreview: `[out:json][timeout:120];
(
  area["name"~"${safeLoc}", i]["admin_level"~"[2-8]"]->.searchArea;
  (
    node["amenity"="${matchedAmenity}"](area.searchArea);
    way["amenity"="${matchedAmenity}"](area.searchArea);
  );
);
out center 200;`,
      };
    }
  }

  const safe = (query || "<query>").replace(/"/g, '\\"');
  return {
    mode: "name_search",
    amenity: null,
    location: location || null,
    pattern: "name",
    overpassPreview: `[out:json][timeout:120];
(
  node["name"~"${safe}", i];
  way["name"~"${safe}", i];
  relation["name"~"${safe}", i];
);
out center 200;`,
  };
}
