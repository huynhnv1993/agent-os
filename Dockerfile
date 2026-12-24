# ==============================================================================
# Cục Súc Agent OS — Production Multi-Stage Dockerfile (Node 24 + glibc)
# Hỗ trợ cả PA3 (Gemini CLI OAuth mount - default), PA1 (openai-compatible), PA2 (agy-bridge)
# ==============================================================================

FROM node:24-bookworm-slim AS builder
WORKDIR /app

COPY package*.json ./
RUN npm ci

COPY tsconfig.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM node:24-bookworm-slim AS runtime
WORKDIR /app

# ffmpeg (PhoWhisper voice decode) + tesseract-ocr (vie+eng) + ca-certificates
RUN apt-get update && apt-get install -y --no-install-recommends \
    ffmpeg \
    tesseract-ocr \
    tesseract-ocr-vie \
    ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# PA3 Default: Gemini CLI in container (mounts OAuth ~/.gemini from host)
RUN npm install -g @google/gemini-cli && npm cache clean --force

RUN mkdir -p /app/workspace/downloads /app/workspace/exports /app/workspace/.bot \
    /home/node/.gemini /home/node/.codex /home/node/.cache \
    && chown -R node:node /app /home/node

COPY --from=builder --chown=node:node /app/package*.json ./
COPY --from=builder --chown=node:node /app/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/dist ./dist
COPY --from=builder --chown=node:node /app/src/admin/web ./src/admin/web

ENV NODE_ENV=production \
    HOME=/home/node \
    SANDBOX_ROOT=/app/workspace \
    TZ=Asia/Ho_Chi_Minh

USER node

VOLUME ["/app/workspace", "/home/node/.cache"]

HEALTHCHECK --interval=45s --timeout=10s --start-period=120s --retries=3 \
  CMD node -e "const fs=require('fs');const p=(process.env.SANDBOX_ROOT||'/app/workspace')+'/.bot/heartbeat.json';if(!fs.existsSync(p))process.exit(1);const h=JSON.parse(fs.readFileSync(p,'utf8'));if(Date.now()-Date.parse(h.updatedAt)>180000)process.exit(1);"

CMD ["node", "dist/index.js"]
