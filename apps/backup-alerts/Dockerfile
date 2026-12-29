FROM node:24.22.3-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54
WORKDIR /app
COPY apps/backup-alerts/src/ apps/backup-alerts/src/
COPY deploy/victoriametrics/backup-schedules.ts deploy/victoriametrics/
COPY deploy/nas-backup/schedules.ts deploy/nas-backup/
USER 1000:1000
ENTRYPOINT ["node", "/app/apps/backup-alerts/src/main.ts"]
