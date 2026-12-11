# Google Sheets service (optional export — SQLite is source of truth)
# Supports non-blocking background queue, micro-batched rate-limited inserts,
# live periodic rating sort, and guaranteed drain+sort on run completion/stop.

import os
import queue
import threading
import time
from typing import Any, Dict, List, Optional

import gspread
from dotenv import load_dotenv
from google.oauth2.service_account import Credentials

load_dotenv()

SCOPES = ["https://www.googleapis.com/auth/spreadsheets"]

SPREADSHEET_ID = os.getenv("SPREADSHEET_ID", "")

SHEET_HEADERS = [
    "UUID",
    "Name",
    "Category",
    "Address",
    "Phone",
    "Website",
    "Email",
    "Rating",
    "Review Count",
    "Open Hours",
    "Latitude",
    "Longitude",
    "Source",
    "Query",
    "Quality Score",
    "Created At",
]

# 1-based column indices in SHEET_HEADERS for server-side Google Sheets sorting
_COL_RATING = 8
_COL_REVIEW_COUNT = 9
_COL_QUALITY_SCORE = 15

_MIN_API_INTERVAL_S = 1.15  # Google Sheets API allows ~60 writes/min/user
_SORT_EVERY_N_ROWS = 10
_MAX_BATCH_SIZE = 5

_sheet = None
_headers_initialized = False
_sheets_lock = threading.Lock()
_last_write_ts = 0.0

_row_queue: "queue.Queue[Optional[list]]" = queue.Queue()
_worker_thread: Optional[threading.Thread] = None
_worker_lock = threading.Lock()
_drain_event = threading.Event()
_drain_event.set()

_SHEETS_STATS: Dict[str, Any] = {
    "sheets_status": "idle",
    "sheets_queued": 0,
    "sheets_synced": 0,
    "sheets_errors": 0,
}
_stats_lock = threading.Lock()


def sheets_export_enabled() -> bool:
    return os.getenv("ENABLE_SHEETS_EXPORT", "false").lower() in {"1", "true", "yes"}


def get_sheets_stats() -> Dict[str, Any]:
    with _stats_lock:
        snapshot = dict(_SHEETS_STATS)
    snapshot["sheets_enabled"] = sheets_export_enabled()
    if not snapshot["sheets_enabled"] and snapshot["sheets_status"] == "idle":
        snapshot["sheets_status"] = "disabled"
    return snapshot


def _set_sheets_stats(**updates: Any) -> None:
    with _stats_lock:
        _SHEETS_STATS.update(updates)


def _pace_api_call() -> None:
    global _last_write_ts
    elapsed = time.monotonic() - _last_write_ts
    if elapsed < _MIN_API_INTERVAL_S:
        time.sleep(_MIN_API_INTERVAL_S - elapsed)
    _last_write_ts = time.monotonic()


def get_sheet():
    global _sheet
    if _sheet is not None:
        return _sheet

    sheet_id = os.getenv("SPREADSHEET_ID", SPREADSHEET_ID)
    if not sheet_id:
        raise ValueError("SPREADSHEET_ID is not set in environment")

    creds_path = os.path.join(os.path.dirname(__file__), "..", "..", "credentials.json")
    if not os.path.exists(creds_path):
        creds_path = "credentials.json"

    if not os.path.exists(creds_path):
        raise FileNotFoundError(f"credentials.json not found at {creds_path}")

    creds = Credentials.from_service_account_file(
        creds_path,
        scopes=SCOPES,
    )
    client = gspread.authorize(creds)
    _sheet = client.open_by_key(sheet_id).sheet1
    return _sheet


def ensure_headers(sheet) -> None:
    """Ensure Google Sheet has enough columns and the full 16-column header row."""
    global _headers_initialized
    if _headers_initialized:
        return

    try:
        if getattr(sheet, "col_count", 0) < len(SHEET_HEADERS):
            _pace_api_call()
            sheet.resize(cols=len(SHEET_HEADERS))
        first_row = sheet.row_values(1)
        if not first_row:
            _pace_api_call()
            sheet.insert_row(SHEET_HEADERS, index=1)
        elif len(first_row) < len(SHEET_HEADERS):
            _pace_api_call()
            sheet.update(range_name="A1:P1", values=[SHEET_HEADERS])
        _headers_initialized = True
    except Exception as e:
        print(f"⚠️ Could not verify/update sheet headers: {e}")


def sort_sheet_by_rating(sheet) -> None:
    """Sort all data rows (row 2 onward) descending by Rating, Review Count, Quality Score."""
    global _sheet
    ensure_headers(sheet)
    row_count = max(2, int(getattr(sheet, "row_count", 2) or 2))
    if row_count <= 2:
        return
    _pace_api_call()
    sheet.sort(
        (_COL_RATING, "des"),
        (_COL_REVIEW_COUNT, "des"),
        (_COL_QUALITY_SCORE, "des"),
        range=f"A2:P{row_count}",
    )


def _execute_with_retry(fn, retries: int = 3):
    global _sheet
    for attempt in range(retries):
        try:
            return fn()
        except Exception as exc:
            _sheet = None
            msg = str(exc)
            is_rate = "429" in msg or "quota" in msg.lower() or "503" in msg or "500" in msg
            if attempt < retries - 1 and is_rate:
                wait_s = 3.0 * (attempt + 1)
                print(f"🐢 Google Sheets retry {attempt + 1}/{retries} in {wait_s}s: {exc}")
                time.sleep(wait_s)
                continue
            raise


def _append_batch_and_maybe_sort(batch: List[list], *, force_sort: bool = False) -> None:
    if not batch and not force_sort:
        return

    def _op() -> None:
        with _sheets_lock:
            sheet = get_sheet()
            ensure_headers(sheet)
            if batch:
                _pace_api_call()
                sheet.append_rows(batch, value_input_option="USER_ENTERED")
            if force_sort:
                _set_sheets_stats(sheets_status="sorting")
                sort_sheet_by_rating(sheet)

    _execute_with_retry(_op)


def _sheets_worker_loop() -> None:
    unsorted_since_last = 0
    while True:
        item = _row_queue.get()
        if item is None:
            # Flush sentinel: sort any rows synced during this run and signal drain complete
            try:
                if unsorted_since_last > 0 or _SHEETS_STATS.get("sheets_synced", 0) > 0:
                    _append_batch_and_maybe_sort([], force_sort=True)
                    print("📊 Google Sheet sorted by Rating (descending)")
                _set_sheets_stats(sheets_status="done", sheets_queued=0)
            except Exception as exc:
                print(f"⚠️ Final Google Sheets sort failed: {exc}")
                with _stats_lock:
                    _SHEETS_STATS["sheets_errors"] += 1
                    _SHEETS_STATS["sheets_status"] = "error"
            finally:
                unsorted_since_last = 0
                _drain_event.set()
                _row_queue.task_done()
            continue

        batch: List[list] = [item]
        # Coalesce up to _MAX_BATCH_SIZE quickly so rows stream live while saving API quota
        deadline = time.monotonic() + 0.35
        while len(batch) < _MAX_BATCH_SIZE:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                break
            try:
                nxt = _row_queue.get(timeout=remaining)
                if nxt is None:
                    # Put sentinel back so final sort runs right after this batch
                    _row_queue.put(None)
                    _row_queue.task_done()
                    break
                batch.append(nxt)
            except queue.Empty:
                break

        try:
            _set_sheets_stats(sheets_status="syncing")
            unsorted_since_last += len(batch)
            periodic_sort = unsorted_since_last >= _SORT_EVERY_N_ROWS
            _append_batch_and_maybe_sort(batch, force_sort=periodic_sort)
            if periodic_sort:
                unsorted_since_last = 0
            with _stats_lock:
                _SHEETS_STATS["sheets_synced"] += len(batch)
                _SHEETS_STATS["sheets_queued"] = max(0, _SHEETS_STATS["sheets_queued"] - len(batch))
            print(f"✅ Appended {len(batch)} row(s) to Google Sheets (total synced: {_SHEETS_STATS['sheets_synced']})")
        except Exception as exc:
            print(f"⚠️ Error syncing batch to Google Sheets: {exc}")
            with _stats_lock:
                _SHEETS_STATS["sheets_errors"] += 1
                _SHEETS_STATS["sheets_queued"] = max(0, _SHEETS_STATS["sheets_queued"] - len(batch))
        finally:
            for _ in batch:
                _row_queue.task_done()


def _ensure_worker_started() -> None:
    global _worker_thread
    with _worker_lock:
        if _worker_thread is None or not _worker_thread.is_alive():
            _worker_thread = threading.Thread(
                target=_sheets_worker_loop,
                name="google-sheets-sync",
                daemon=True,
            )
            _worker_thread.start()


def start_sheets_run() -> None:
    """Reset per-run Sheets telemetry at the start of an agent run."""
    if not sheets_export_enabled():
        _set_sheets_stats(sheets_status="disabled", sheets_queued=0, sheets_synced=0, sheets_errors=0)
        return
    _ensure_worker_started()
    _set_sheets_stats(sheets_status="syncing", sheets_queued=0, sheets_synced=0, sheets_errors=0)


def enqueue_sheet_row(row: list) -> bool:
    """Queue a lead row for non-blocking background Google Sheets insertion + sorting."""
    if not sheets_export_enabled():
        return False
    _ensure_worker_started()
    _drain_event.clear()
    with _stats_lock:
        _SHEETS_STATS["sheets_queued"] += 1
        if _SHEETS_STATS["sheets_status"] in ("idle", "done", "disabled"):
            _SHEETS_STATS["sheets_status"] = "syncing"
    _row_queue.put(row)
    return True


def flush_and_sort_sheets(timeout: float = 120.0) -> bool:
    """Signal the Sheets worker to finish all queued rows and perform a final rating sort."""
    if not sheets_export_enabled():
        _set_sheets_stats(sheets_status="disabled", sheets_queued=0)
        return True
    _ensure_worker_started()
    _drain_event.clear()
    _row_queue.put(None)
    return _drain_event.wait(timeout=timeout)


def append_row(row):
    """Backward-compatible synchronous single-row append (used by test_sheets.py)."""
    if not sheets_export_enabled():
        return False

    def _op() -> None:
        with _sheets_lock:
            sheet = get_sheet()
            ensure_headers(sheet)
            _pace_api_call()
            sheet.append_row(row, value_input_option="USER_ENTERED")

    _execute_with_retry(_op)
    print(f"✅ Successfully appended row to Google Sheets: {row[1] if len(row) > 1 else 'N/A'}")
    return True


def read_all():
    with _sheets_lock:
        try:
            sheet = get_sheet()
            ensure_headers(sheet)
            return sheet.get_all_records()
        except Exception as e:
            global _sheet
            _sheet = None
            print(f"⚠️ Error reading from Google Sheets: {e}")
            return []
