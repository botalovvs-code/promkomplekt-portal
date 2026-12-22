FROM python:3.13-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    HOST=0.0.0.0 \
    PORT=8080 \
    PORTAL_DATA_DIR=/data \
    PORTAL_DEMO=1 \
    SEED_ON_FIRST_RUN=1 \
    ONEC_MODE=mock

WORKDIR /app

COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

COPY app.py ./
COPY portal ./portal

# Каталог для SQLite и secret.key. На Railway сюда монтируется volume /data.
RUN mkdir -p /data

EXPOSE 8080

CMD ["python", "app.py"]
