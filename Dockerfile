FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production NODE_NO_WARNINGS=1
COPY package*.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY public ./public
RUN mkdir -p /data && chown node:node /data
ENV DB_PATH=/data/ide-hub.db PORT=3000
EXPOSE 3000
USER node
CMD ["node", "src/server.ts"]
