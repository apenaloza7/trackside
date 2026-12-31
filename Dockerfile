FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    HOST=0.0.0.0 \
    PORT=8081 \
    DB_PATH=/app/data/activities.db \
    COACH_MEMORY_PATH=/app/data/coach_memory.md \
    GARMIN_TOKENS_DIR=/tokens \
    GARMINTOKENS=/tokens \
    TZ=America/New_York \
    ENABLE_SYNC_SCHEDULER=true \
    SYNC_HOURS=14,22

WORKDIR /app

# git is needed for pip installing garmin-mcp from GitHub; tzdata for ZoneInfo
RUN apt-get update \
    && apt-get install -y --no-install-recommends git tzdata \
    && rm -rf /var/lib/apt/lists/*

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY backend/ ./backend/
COPY scripts/ ./scripts/
COPY docker-entrypoint.sh ./docker-entrypoint.sh
COPY LICENSE ./LICENSE

RUN chmod +x /app/docker-entrypoint.sh \
    && mkdir -p /app/data /tokens

EXPOSE 8081

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
    CMD python -c "import os, urllib.request; urllib.request.urlopen(f'http://127.0.0.1:{os.getenv(\"PORT\", \"8081\")}/api/status', timeout=3)"

ENTRYPOINT ["/app/docker-entrypoint.sh"]
