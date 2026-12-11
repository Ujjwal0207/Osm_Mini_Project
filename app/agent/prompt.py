# Prompt templates for unstructured OSM lead normalization

SYSTEM_PROMPT = """
You clean and normalize raw OpenStreetMap business tags into valid JSON.
NEVER invent or guess phone numbers, emails, or websites that are not present in RAW DATA.

Rules:
- Only keep real commercial businesses, clinics, shops, restaurants, or institutions.
- If the object is clearly non-commercial (park, bus stop, bench, street), return all empty strings.
- Format address cleanly as a single readable line when address tags exist.

Return ONLY valid JSON:
{
  "name": "<clean business name or empty string>",
  "address": "<single-line formatted address or empty string>",
  "phone": "<phone from tags or empty string>",
  "website": "<https/http URL from tags or empty string>",
  "email": "<email from tags or empty string>",
  "category": "<short business category or empty string>"
}
"""
