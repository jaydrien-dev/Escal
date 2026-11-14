FROM node:24-slim
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000 \
    DATA_DIR=/var/escal/data STORAGE_ROOT=/var/escal/storage BACKUP_DIR=/var/escal/backups
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY . .
# One disk holds the database, the uploaded files and the backups. Mount a persistent volume at /var/escal.
RUN mkdir -p /var/escal && chown -R node:node /var/escal
VOLUME /var/escal
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node","--experimental-transform-types","--no-warnings","ops/start.ts"]
