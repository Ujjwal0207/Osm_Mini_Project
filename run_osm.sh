#!/bin/bash

BACKEND_PID=""
FRONTEND_PID=""

# Function to handle cleanup on exit (kills uvicorn reloader children + UI server cleanly)
cleanup() {
    echo ""
    echo "Stopping OSM Agentic AI services..."
    if [ -n "$BACKEND_PID" ]; then
        pkill -TERM -P "$BACKEND_PID" 2>/dev/null || true
        kill -TERM "$BACKEND_PID" 2>/dev/null || true
    fi
    if [ -n "$FRONTEND_PID" ]; then
        kill -TERM "$FRONTEND_PID" 2>/dev/null || true
    fi
    wait "$BACKEND_PID" "$FRONTEND_PID" 2>/dev/null || true
    exit 0
}

# Trap SIGINT (Ctrl+C) and SIGTERM
trap cleanup SIGINT SIGTERM

# Prefer the local virtual environment interpreter even if the folder was moved
if [ -x "venv/bin/python3" ]; then
    PYTHON_BIN="./venv/bin/python3"
    export PATH="$PWD/venv/bin:$PATH"
else
    PYTHON_BIN="python3"
fi

# Build frontend assets if ui/dist does not exist yet
if [ ! -d "ui/dist" ] && [ -f "ui/package.json" ] && command -v npm >/dev/null 2>&1; then
    echo "Building frontend bundle..."
    (cd ui && npm install --no-audit --no-fund && npm run build)
fi

echo "Starting FastAPI Backend..."
"$PYTHON_BIN" -m uvicorn app.main:app --reload --host 0.0.0.0 --port 8000 &
BACKEND_PID=$!

echo "Starting Web Frontend UI..."
"$PYTHON_BIN" ui/server.py &
FRONTEND_PID=$!

echo "========================================="
echo "OSM Agentic AI is up and running!"
echo "Backend/API: http://localhost:8000"
echo "API Docs:    http://localhost:8000/docs"
echo "Frontend:    http://localhost:8501"
echo "Press Ctrl+C to stop both services."
echo "========================================="

# Wait indefinitely until interrupted
wait
