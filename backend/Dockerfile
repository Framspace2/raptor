FROM node:24-alpine
RUN apk add --no-cache python3 make g++ openssl su-exec tzdata
WORKDIR /app
COPY package*.json ./
# npm ci: esattamente le versioni di package-lock.json
RUN npm ci --omit=dev && npm cache clean --force && apk del python3 make g++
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
