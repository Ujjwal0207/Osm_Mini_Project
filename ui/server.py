"""
Production UI static server and reverse proxy for OSM Agentic AI.
Serves the compiled Vite/React SPA from ui/dist and proxies /api/* to BACKEND_URL.
"""

from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
import mimetypes
import os
from pathlib import Path
from urllib.parse import urlsplit

import httpx

UI_DIR = Path(__file__).resolve().parent
DIST_DIR = UI_DIR / "dist"
BACKEND_URL = os.getenv("BACKEND_URL", "http://localhost:8000").rstrip("/")
PORT = int(os.getenv("UI_PORT", "8501"))
HOST = os.getenv("UI_HOST", "0.0.0.0")

_HTTP_CLIENT = httpx.Client(timeout=20.0, trust_env=False)


class OsmUiHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(DIST_DIR), **kwargs)

    def log_message(self, format: str, *args) -> None:
        # Keep logs concise
        pass

    def _send_json(self, status: int, payload: dict) -> None:
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _proxy_api(self, method: str) -> None:
        parsed = urlsplit(self.path)
        upstream_path = parsed.path[4:] or "/"
        if parsed.query:
            upstream_url = f"{BACKEND_URL}{upstream_path}?{parsed.query}"
        else:
            upstream_url = f"{BACKEND_URL}{upstream_path}"

        content_length = int(self.headers.get("Content-Length", "0") or "0")
        body = self.rfile.read(content_length) if content_length > 0 else None

        forward_headers = {}
        if "Content-Type" in self.headers:
            forward_headers["Content-Type"] = self.headers["Content-Type"]
        if "Accept" in self.headers:
            forward_headers["Accept"] = self.headers["Accept"]

        try:
            resp = _HTTP_CLIENT.request(
                method=method,
                url=upstream_url,
                content=body,
                headers=forward_headers,
            )
            self.send_response(resp.status_code)
            content_type = resp.headers.get("content-type", "application/json; charset=utf-8")
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(resp.content)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(resp.content)
        except httpx.RequestError as exc:
            self._send_json(
                502,
                {
                    "error": "Backend service unreachable",
                    "detail": str(exc),
                    "backend_url": BACKEND_URL,
                },
            )

    def _serve_spa(self) -> None:
        parsed = urlsplit(self.path)
        req_path = parsed.path.lstrip("/")

        if parsed.path in ("/health", "/_stcore/health"):
            self._send_json(200, {"status": "ok", "backend_url": BACKEND_URL})
            return

        if not DIST_DIR.exists():
            self._send_json(
                503,
                {
                    "error": "Frontend build missing",
                    "detail": "Run 'npm install && npm run build' inside ui/ first.",
                },
            )
            return

        candidate = (DIST_DIR / req_path).resolve()
        # Ensure resolved path stays within DIST_DIR
        try:
            candidate.relative_to(DIST_DIR.resolve())
            inside_dist = True
        except ValueError:
            inside_dist = False

        if inside_dist and candidate.is_file():
            file_path = candidate
        else:
            file_path = DIST_DIR / "index.html"

        data = file_path.read_bytes()
        mime_type, _ = mimetypes.guess_type(str(file_path))
        if not mime_type:
            mime_type = "application/octet-stream"
        if mime_type.startswith("text/") or mime_type in ("application/javascript", "application/json", "image/svg+xml"):
            mime_type = f"{mime_type}; charset=utf-8"

        self.send_response(200)
        self.send_header("Content-Type", mime_type)
        self.send_header("Content-Length", str(len(data)))
        if file_path.name == "index.html":
            self.send_header("Cache-Control", "no-cache")
        else:
            self.send_header("Cache-Control", "public, max-age=31536000, immutable")
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self) -> None:
        if self.path == "/api" or self.path.startswith("/api/"):
            self._proxy_api("GET")
        else:
            self._serve_spa()

    def do_POST(self) -> None:
        if self.path == "/api" or self.path.startswith("/api/"):
            self._proxy_api("POST")
        else:
            self._send_json(405, {"error": "Method not allowed"})

    def do_OPTIONS(self) -> None:
        self.send_response(204)
        self.send_header("Allow", "GET, POST, OPTIONS")
        self.end_headers()


def main() -> None:
    server = ThreadingHTTPServer((HOST, PORT), OsmUiHandler)
    print(f"OSM Agentic AI UI listening on http://{HOST}:{PORT} (proxying /api -> {BACKEND_URL})")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
