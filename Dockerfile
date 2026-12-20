FROM node:22-bookworm-slim

ENV DEBIAN_FRONTEND=noninteractive
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    ffmpeg \
    pulseaudio \
    python3 \
    fonts-noto-core \
    fonts-noto-color-emoji \
    fonts-liberation \
    && curl -fsSL https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp -o /usr/local/bin/yt-dlp \
    && chmod a+rx /usr/local/bin/yt-dlp \
    && ARCH="$(dpkg --print-architecture)" \
    && curl -fsSL "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-${ARCH}" -o /usr/local/bin/cloudflared \
    && chmod a+rx /usr/local/bin/cloudflared \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json ./
RUN npm install --no-audit --no-fund \
    && npx playwright install --with-deps chromium \
    && chmod -R 777 /ms-playwright

COPY . .
RUN mkdir -p /app/.browser-profile /tmp/pulse-runtime \
    && chown -R node:node /app /tmp/pulse-runtime

USER node
ENV XDG_RUNTIME_DIR=/tmp/pulse-runtime

EXPOSE 3000
CMD ["node", "scripts/codespace-start.js"]
