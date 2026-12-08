# Resolv service + terminal. Build: docker build -t resolv .   Run: docker run -p 8000:8000 resolv
FROM python:3.13-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 RESOLV_HOST=0.0.0.0 RESOLV_DATA_DIR=/data
WORKDIR /app
COPY server/requirements.txt server/requirements.lock server/
RUN pip install --no-cache-dir --require-hashes -r server/requirements.lock && useradd --create-home --uid 10001 resolv && mkdir -p /data && chown resolv /data
COPY server server
COPY terminal terminal
COPY research/reports research/reports
COPY index.html methodology.html 404.html style.css script.js robots.txt sitemap.xml og.png terminal-preview.png ./
USER resolv
WORKDIR /app/server
EXPOSE 8000
# In a container the browser reaches the app through a published port, so allow its host name
# (set RESOLV_ALLOWED_HOSTS) and either keep writes local-only or set RESOLV_WRITE_TOKEN.
CMD ["sh", "-c", "uvicorn resolv.api.app:app --host 0.0.0.0 --port 8000 --proxy-headers --no-server-header"]
