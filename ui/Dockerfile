# Multi-stage Dockerfile for OSM Agentic AI Frontend Service
FROM node:22-alpine AS builder

WORKDIR /build/ui
COPY ui/package.json ui/package-lock.json* ./
RUN npm install --no-audit --no-fund
COPY ui/ ./
RUN npm run build

FROM python:3.10-slim

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_NO_CACHE_DIR=1 \
    UI_PORT=8501 \
    UI_HOST=0.0.0.0

WORKDIR /app

COPY requirements.txt .
RUN pip install --no-cache-dir httpx

COPY ui/server.py ./ui/server.py
COPY --from=builder /build/ui/dist ./ui/dist

EXPOSE 8501

CMD ["python", "ui/server.py"]
