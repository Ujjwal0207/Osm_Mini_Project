import asyncio
import json
import os
import sqlite3
import tempfile
import unittest
from pathlib import Path

from bs4 import BeautifulSoup
from fastapi.testclient import TestClient


class TestPipeline(unittest.TestCase):
    def setUp(self) -> None:
        self.tmpdir = tempfile.TemporaryDirectory()
        self.db_path = Path(self.tmpdir.name) / "test_leads.db"
        self._prev_db = os.environ.get("DATABASE_PATH")
        os.environ["DATABASE_PATH"] = str(self.db_path)

        from app.memory.vector_store import reset_memory_cache

        reset_memory_cache()

    def tearDown(self) -> None:
        from app.memory.vector_store import reset_memory_cache

        reset_memory_cache()
        if self._prev_db is None:
            os.environ.pop("DATABASE_PATH", None)
        else:
            os.environ["DATABASE_PATH"] = self._prev_db
        self.tmpdir.cleanup()

    def test_legacy_sqlite_migration_and_upsert_merge(self) -> None:
        # Seed a legacy 10-column SQLite database before running init_db()
        with sqlite3.connect(self.db_path) as conn:
            conn.execute(
                """
                CREATE TABLE leads (
                    uuid TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    address TEXT DEFAULT '',
                    phone TEXT DEFAULT '',
                    website TEXT DEFAULT '',
                    email TEXT DEFAULT '',
                    lat REAL,
                    lon REAL,
                    query TEXT DEFAULT '',
                    created_at TEXT NOT NULL
                )
                """
            )
            conn.execute(
                """
                INSERT INTO leads (uuid, name, address, phone, website, email, lat, lon, query, created_at)
                VALUES ('u1', 'Legacy Clinic', '12 Main St', '', 'https://legacy.example', '', 26.45, 74.63, 'dentist in ajmer', '2026-01-01T00:00:00Z')
                """
            )

        from app.db.sqlite import (
            count_leads,
            get_all_leads,
            get_cached_website,
            get_recent_runs,
            init_db,
            record_run_finish,
            record_run_start,
            save_cached_website,
            upsert_lead,
        )

        init_db()
        self.assertEqual(count_leads(), 1)
        legacy = get_all_leads()[0]
        self.assertGreater(legacy["quality_score"], 0)

        # Upsert matching by name+coords should enrich instead of duplicating
        action, updated = upsert_lead(
            uuid="u2",
            name="Legacy Clinic",
            address="12 Main St, Ajmer",
            phone="+91 98765 43210",
            email="hello@legacy.example",
            lat=26.4501,
            lon=74.6301,
            rating=4.8,
            review_count=120,
            category="Dental clinic",
            source="google_maps",
            place_id="gmaps:abc123",
            query="dentist in ajmer",
        )
        self.assertEqual(action, "updated")
        self.assertEqual(count_leads(), 1)
        self.assertEqual(updated["phone"], "+91 98765 43210")
        self.assertEqual(updated["rating"], 4.8)
        self.assertEqual(updated["source"], "hybrid")

        # FTS5 search & filters
        hits = get_all_leads(q="Legacy", min_rating=4.5, has_phone=True, has_email=True)
        self.assertEqual(len(hits), 1)
        self.assertEqual(len(get_all_leads(min_rating=4.9)), 0)

        # Website cache + scrape_runs
        save_cached_website("https://example.org", {"emails": ["a@b.com"], "phones": [], "rating": None, "review_count": None})
        cached = get_cached_website("https://example.org")
        self.assertIsNotNone(cached)
        self.assertEqual(cached["emails"], ["a@b.com"])

        record_run_start("r1", "dentists in Ajmer", "hybrid")
        record_run_finish("r1", status="done", raw_fetched=10, leads_written=8, leads_updated=2, skipped_duplicates=0, external_enriched=3, errors=0)
        runs = get_recent_runs()
        self.assertEqual(len(runs), 1)
        self.assertEqual(runs[0]["leads_written"], 8)

    def test_contact_extraction_and_ssrf(self) -> None:
        from app.tools.email import clean_email, clean_phone, extract_contacts_from_soup
        from app.tools.scraper import discover_contact_pages, is_safe_url

        self.assertIsNone(clean_email("logo@2x.png"))
        self.assertIsNone(clean_email("alerts@sentry.io"))
        self.assertIsNone(clean_email("user@wixpress.com"))
        self.assertEqual(clean_email("Contact@MaxDent.IN"), "contact@maxdent.in")

        self.assertIsNone(clean_phone("1234567890"))
        self.assertIsNone(clean_phone("2026-12-11"))
        self.assertEqual(clean_phone("tel:+91-98290-12345"), "+91-98290-12345")

        html = """
        <html>
          <head>
            <script type="application/ld+json">
              {"@type":"Dentist","telephone":"+91 145 262 1234","aggregateRating":{"ratingValue":"4.7","reviewCount":85}}
            </script>
          </head>
          <body>
            <img src="banner@2x.jpg"/>
            <a href="mailto:care@dentaclinic.in?subject=Hi">Email Us</a>
            <a href="/about">About</a>
            <a href="/contact-us">Contact Us</a>
            <a href="https://external-site.com/contact">External</a>
          </body>
        </html>
        """
        soup = BeautifulSoup(html, "lxml")
        emails, phones, rating, reviews = extract_contacts_from_soup(soup, soup.get_text(" "), html)
        self.assertEqual(emails, ["care@dentaclinic.in"])
        self.assertEqual(phones, ["+91 145 262 1234"])
        self.assertEqual(rating, 4.7)
        self.assertEqual(reviews, 85)

        pages = discover_contact_pages(soup, "https://dentaclinic.in/")
        self.assertEqual(pages[0], "https://dentaclinic.in/contact-us")
        self.assertIn("https://dentaclinic.in/about", pages)
        self.assertFalse(any("external-site.com" in p for p in pages))

        # SSRF checks
        self.assertFalse(is_safe_url("http://127.0.0.1:8000/leads"))
        self.assertFalse(is_safe_url("http://localhost/admin"))
        self.assertFalse(is_safe_url("http://169.254.169.254/latest/meta-data"))
        self.assertFalse(is_safe_url("ftp://example.com/file"))
        self.assertFalse(is_safe_url("https://user:pass@example.com"))

    def test_gmaps_parser_and_overpass_tag_mapping(self) -> None:
        from app.tools.gmaps_scraper import normalize_google_url, parse_search_results
        from app.tools.overpass import _match_tag_filters

        self.assertEqual(
            normalize_google_url("/url?q=https://clinic.example/home&opi=123"),
            "https://clinic.example/home",
        )

        # Build synthetic Google Maps JSON payload matching tbm=map indices
        b = [None] * 210
        b[2] = ["10 Park Rd", "Ajmer"]
        b[4] = [None, None, None, None, None, None, None, 4.9, 212]
        b[7] = ["/url?q=https://smilecare.in/&sa=U"]
        b[9] = [None, None, 26.469, 74.634]
        b[10] = "data-1"
        b[11] = "SmileCare Dental"
        b[13] = ["Dental clinic", "Dentist"]
        b[78] = "ChIJ_test_1"
        b[178] = [["+91 98290 00112"]]

        closed_b = [None] * 210
        closed_b[11] = "Old Closed Clinic"
        closed_b[88] = ["Permanently closed"]

        payload = ")]}'\n" + json.dumps([["dentists in Ajmer", [None, [None] * 14 + [b], [None] * 14 + [closed_b]]]])
        results = parse_search_results(payload)
        self.assertEqual(len(results), 1)
        self.assertEqual(results[0]["name"], "SmileCare Dental")
        self.assertEqual(results[0]["rating"], 4.9)
        self.assertEqual(results[0]["review_count"], 212)
        self.assertEqual(results[0]["phone"], "+91 98290 00112")
        self.assertEqual(results[0]["website"], "https://smilecare.in/")
        self.assertEqual(results[0]["place_id"], "gmaps:ChIJ_test_1")

        # Word-boundary tag mapping: 'barber' must NOT match 'bar'
        self.assertEqual(_match_tag_filters("barber"), [("shop", "hairdresser")])
        self.assertIn(("tourism", "hotel"), _match_tag_filters("hotels"))
        self.assertIn(("healthcare", "dentist"), _match_tag_filters("dentists"))

    def test_rate_limiter_and_circuit_breaker(self) -> None:
        from app.core.rate_limit import AsyncRateLimiter, CircuitBreaker

        async def _run() -> None:
            limiter = AsyncRateLimiter(min_interval_s=0.05)
            await limiter.acquire()
            await limiter.acquire()

            cb = CircuitBreaker(failure_threshold=2, recovery_seconds=60.0)
            self.assertFalse(await cb.is_open())
            self.assertFalse(await cb.record_failure())
            self.assertTrue(await cb.record_failure())
            self.assertTrue(await cb.is_open())
            await cb.record_success()
            self.assertFalse(await cb.is_open())

        asyncio.run(_run())

    def test_fastapi_endpoints_and_cors(self) -> None:
        from app.main import app

        with TestClient(app) as client:
            r = client.get("/health")
            self.assertEqual(r.status_code, 200)
            self.assertEqual(r.json()["status"], "ok")

            r_leads = client.get("/leads")
            self.assertEqual(r_leads.status_code, 200)
            self.assertEqual(r_leads.json(), [])

            r_runs = client.get("/runs")
            self.assertEqual(r_runs.status_code, 200)
            self.assertEqual(r_runs.json(), [])

            r_stop = client.post("/stop")
            self.assertEqual(r_stop.status_code, 200)
            self.assertFalse(r_stop.json()["stopped"])

    def test_sheets_queue_sorts_by_rating_on_drain(self) -> None:
        from unittest.mock import MagicMock, patch
        from app.services import sheets

        mock_ws = MagicMock()
        mock_ws.col_count = 16
        mock_ws.row_count = 4
        mock_ws.row_values.return_value = sheets.SHEET_HEADERS

        with patch.dict(os.environ, {"ENABLE_SHEETS_EXPORT": "true"}), \
             patch.object(sheets, "get_sheet", return_value=mock_ws), \
             patch.object(sheets, "_pace_api_call", return_value=None):
            sheets._headers_initialized = False
            sheets._sheet = None
            sheets.start_sheets_run()
            sheets.enqueue_sheet_row(["u1", "Place A", "Cafe", "", "", "", "", 4.2, 10, "", "", "", "gmaps", "q", 60, "t"])
            sheets.enqueue_sheet_row(["u2", "Place B", "Cafe", "", "", "", "", 4.9, 50, "", "", "", "gmaps", "q", 80, "t"])
            drained = sheets.flush_and_sort_sheets(timeout=10.0)
            self.assertTrue(drained)
            self.assertGreaterEqual(mock_ws.append_rows.call_count, 1)
            mock_ws.sort.assert_called()
            sort_args = mock_ws.sort.call_args
            self.assertEqual(sort_args.args[0], (8, "des"))
            self.assertEqual(sort_args.kwargs["range"], "A2:P4")
            stats = sheets.get_sheets_stats()
            self.assertEqual(stats["sheets_status"], "done")
            self.assertEqual(stats["sheets_synced"], 2)

    def test_mid_run_stop_halts_new_leads_and_drains_sheets(self) -> None:
        from unittest.mock import MagicMock, patch
        from app.agent.agent import get_agent_stats_snapshot, request_stop, run_agent
        from app.db.sqlite import count_leads, init_db
        from app.services import sheets

        init_db()
        mock_ws = MagicMock()
        mock_ws.col_count = 16
        mock_ws.row_count = 20
        mock_ws.row_values.return_value = sheets.SHEET_HEADERS

        distinct_names = [
            "Blue Tokai Roasters", "Third Wave Bakery", "Horizon Dental Studio",
            "Green Leaf Pharmacy", "Silver Oak Hotel", "Lotus Eye Hospital",
            "Apex Fitness Club", "Sunrise Bookstore", "Meridian Opticians",
            "Amber Bistro Lounge", "Velvet Espresso Bar", "Cedar Wood Clinic",
        ]
        fake_gmaps = {
            "status": "ok",
            "results": [
                {
                    "name": nm,
                    "address": f"{10 + idx} Station Road, Ajmer",
                    "phone": f"98290{idx:05d}",
                    "website": "",
                    "email": "",
                    "category": "Cafe",
                    "rating": round(4.0 + (idx % 9) * 0.1, 1),
                    "review_count": (idx + 1) * 15,
                    "open_hours": "",
                    "lat": 26.45 + idx * 0.01,
                    "lon": 74.63 + idx * 0.01,
                    "place_id": f"gmaps:stop_test_{idx}",
                    "source": "google_maps",
                }
                for idx, nm in enumerate(distinct_names)
            ],
        }

        async def _slow_enrich(raw):
            await asyncio.sleep(0.05)
            return dict(raw)

        async def _run() -> None:
            async def _trigger_stop():
                for _ in range(100):
                    snap = get_agent_stats_snapshot()
                    if snap["leads_written"] >= 3 or snap["status"] not in ("running", "stopping"):
                        break
                    await asyncio.sleep(0.01)
                request_stop()

            with patch.dict(os.environ, {"ENABLE_SHEETS_EXPORT": "true", "LEAD_CONCURRENCY": "2"}), \
                 patch("app.agent.agent.geocode_location", return_value=None), \
                 patch("app.agent.agent.search_google_maps", return_value=fake_gmaps), \
                 patch("app.agent.agent.search_overpass", return_value=[]), \
                 patch("app.agent.agent.enrich_lead", side_effect=_slow_enrich), \
                 patch("app.agent.agent.is_duplicate", return_value=False), \
                 patch("app.agent.agent.record_embedding", return_value=None), \
                 patch.object(sheets, "get_sheet", return_value=mock_ws), \
                 patch.object(sheets, "_pace_api_call", return_value=None):
                sheets._headers_initialized = False
                sheets._sheet = None
                await asyncio.gather(
                    run_agent("cafes in test", source="hybrid", limit=12),
                    _trigger_stop(),
                )

        asyncio.run(_run())
        stats = get_agent_stats_snapshot()
        saved = count_leads()
        self.assertEqual(stats["status"], "stopped")
        self.assertEqual(stats["errors"], 0)
        self.assertGreaterEqual(saved, 3)
        self.assertLess(saved, 12)
        self.assertEqual(stats["sheets_synced"], saved)
        self.assertEqual(stats["sheets_status"], "done")
        mock_ws.sort.assert_called()


if __name__ == "__main__":
    unittest.main()
