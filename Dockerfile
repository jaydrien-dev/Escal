FROM node:24-slim
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000 \
    DATA_DIR=/var/escal/data STORAGE_ROOT=/var/escal/storage BACKUP_DIR=/var/escal/backups
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
# A browser and fonts, so the helpers can draw diagrams and write PDFs (artifacts/render.ts). Without it only the text forms (Markdown, Mermaid, Word, HTML) can be made. The renderer was run here with the production Node flags and BROWSER_NO_SANDBOX=1; this apt step itself was not built (no Docker on the dev machine), so check it on the first deploy. Settings shows whether the server can draw.
RUN apt-get update && apt-get install -y --no-install-recommends chromium fonts-liberation fonts-noto-core && rm -rf /var/lib/apt/lists/*
ENV BROWSER_PATH=/usr/bin/chromium BROWSER_NO_SANDBOX=1
COPY . .
# One disk holds the database, the uploaded files and the backups. Mount a persistent volume at /var/escal.
RUN mkdir -p /var/escal && chown -R node:node /var/escal
VOLUME /var/escal
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node","--experimental-transform-types","--no-warnings","ops/start.ts"]
