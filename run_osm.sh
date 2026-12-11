#!/bin/bash

# Function to handle cleanup on exit
cleanup() {
    echo ""
    echo "Stopping OSM Agentic AI services..."
    kill $BACKEND_PID $FRONTEND_PID 2>/dev/null
    exit
}

# Trap SIGINT (Ctrl+C) and call the cleanup function
trap cleanup SIGINT

# Activate the single virtual environment at the project root
if [ -d "venv" ]; then
    source venv/bin/activate
fi

# Build frontend assets if ui/dist does not exist yet
if [ ! -d "ui/dist" ] && [ -f "ui/package.json" ] && command -v npm >/dev/null 2>&1; then
    echo "Building frontend bundle..."
    (cd ui && npm install --no-audit --no-fund && npm run build)
fi

echo "Starting FastAPI Backend..."
uvicorn app.main:app --reload --host 0.0.0.0 --port 8000 &
BACKEND_PID=$!

echo "Starting Web Frontend UI..."
python3 ui/server.py &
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
