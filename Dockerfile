FROM node:24-bookworm-slim
WORKDIR /app/server
COPY server/package*.json ./
RUN npm ci --omit=dev --ignore-scripts \
    && mkdir /data \
    && chown node:node /data
COPY server/*.mjs ./
COPY public/index.html /app/public/
USER node
ENV WHALE_DATA_DIR=/data
EXPOSE 3210
CMD ["node", "index.mjs"]
