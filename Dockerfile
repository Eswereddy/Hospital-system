FROM node:20-bookworm-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY client/package*.json client/
RUN npm --prefix client ci
COPY . .
RUN npm --prefix client run build

FROM node:20-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production PORT=4000 DB_PATH=/data/jeevan-kavach.db SEED_DEMO=1
COPY --from=build /app /app
VOLUME /data
EXPOSE 4000
CMD ["node", "server/index.js"]
