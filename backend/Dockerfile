FROM node:24-alpine
RUN apk add --no-cache openssl su-exec tzdata
WORKDIR /app
COPY package*.json ./
# npm ci: esattamente le versioni di package-lock.json
# --ignore-scripts: better-sqlite3 porta già il binario per musl (x64 e arm64), ma
# npm proverebbe lo stesso a compilarlo. Vale per tutti i pacchetti: oggi nessun altro
# ha script d'installazione. Dove il binario manca, la prova qui sotto ferma la build.
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force \
  && node -e "new (require('better-sqlite3'))(':memory:').close()"
COPY . .
RUN mkdir -p /app/data /app/certs /app/backups
COPY entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh
ARG RAPTOR_VERSIONE
ENV RAPTOR_VERSIONE=${RAPTOR_VERSIONE}
ENV NODE_ENV=production DB_PATH=/app/data/raptor.db
EXPOSE 3000 3443
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -qO- http://127.0.0.1:${PORT:-3000}/healthz >/dev/null || exit 1
# Parte come root solo per preparare i volumi: entrypoint.sh passa poi a «node».
ENTRYPOINT ["/entrypoint.sh"]
