FROM denoland/deno:bin AS deno

FROM python:3.12-slim

COPY --from=deno /deno /usr/local/bin/deno

RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg ca-certificates \
    && rm -rf /var/lib/apt/lists/*

RUN pip install --no-cache-dir -U "yt-dlp[default]"

WORKDIR /app
COPY companion/ff_companion.py /app/ff_companion.py

ENV PORT=8787
ENV FF_CLOUD_MODE=1

EXPOSE 8787

CMD ["python", "-u", "/app/ff_companion.py"]
