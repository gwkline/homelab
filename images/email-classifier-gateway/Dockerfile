FROM node:24.22.3-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54 AS build
WORKDIR /src
COPY package.json package-lock.json ./
COPY deploy/email-classifier/package.json deploy/email-classifier/
COPY packages/process/package.json packages/process/
RUN npm ci -w deploy/email-classifier --ignore-scripts --no-audit --no-fund
COPY deploy/email-classifier/src/gateway/ deploy/email-classifier/src/gateway/
RUN npm run build -w deploy/email-classifier

FROM node:24.22.3-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build --chown=1000:1000 /src/deploy/email-classifier/dist/gateway.js ./dist/gateway.js
USER node
EXPOSE 8080
CMD ["node", "dist/gateway.js"]
