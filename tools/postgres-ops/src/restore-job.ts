import { Schema } from "effect";

// The Postgres image has the matching pg_restore and PVC access, but no Node.
export const restoreScript = `
set -- "$1"/knowledge-*.dump
if [ ! -f "$1" ]; then
  echo "no knowledge dump found" >&2
  exit 1
fi
dump="$(ls -1dt "$@" | head -n 1)"
echo "restoring $dump into $TARGET_DB"
n=0
until psql --dbname="$TARGET_DB" --command='SELECT 1' >/dev/null 2>&1; do
  n=$((n + 1))
  [ "$n" -ge 6 ] && { echo "connect refused after $n attempts"; exit 1; }
  echo "connect attempt $n failed; retrying in 20s"
  sleep 20
done
pg_restore --exit-on-error --no-comments --dbname="$TARGET_DB" "$dump"
echo "restore done"
`;

interface RestoreJobOptions {
  readonly cluster: string;
  readonly image: string;
  readonly name: string;
  readonly namespace: string;
  readonly scratch: string;
}

const encodeJob = Schema.encodeEffect(Schema.fromJsonString(Schema.JsonObject));

export const restoreJob = ({
  cluster,
  image,
  name,
  namespace,
  scratch,
}: RestoreJobOptions) => {
  const labels = { app: "pg-backup" };
  const credentials = (key: string) => ({
    secretKeyRef: { key, name: `${cluster}-knowledge-owner` },
  });
  return encodeJob({
    apiVersion: "batch/v1",
    kind: "Job",
    metadata: { labels, name, namespace },
    spec: {
      backoffLimit: 0,
      template: {
        metadata: { labels },
        spec: {
          automountServiceAccountToken: false,
          containers: [
            {
              args: [restoreScript, "pg-restore", "/backup"],
              command: ["/bin/sh", "-eu", "-c"],
              env: [
                { name: "PGHOST", value: `${cluster}-rw.${namespace}.svc` },
                { name: "PGUSER", valueFrom: credentials("username") },
                { name: "PGPASSWORD", valueFrom: credentials("password") },
                { name: "PGSSLMODE", value: "verify-full" },
                { name: "PGSSLROOTCERT", value: "/certs/ca.crt" },
                { name: "TARGET_DB", value: scratch },
              ],
              image,
              name: "pg-restore",
              resources: {
                limits: { memory: "1Gi" },
                requests: { cpu: "100m", memory: "128Mi" },
              },
              securityContext: {
                allowPrivilegeEscalation: false,
                capabilities: { drop: ["ALL"] },
                readOnlyRootFilesystem: true,
              },
              volumeMounts: [
                { mountPath: "/backup", name: "backup" },
                { mountPath: "/certs", name: "ca", readOnly: true },
                { mountPath: "/tmp", name: "tmp" },
              ],
            },
          ],
          restartPolicy: "Never",
          securityContext: {
            fsGroup: 26,
            runAsGroup: 26,
            runAsNonRoot: true,
            runAsUser: 26,
            seccompProfile: { type: "RuntimeDefault" },
          },
          volumes: [
            {
              name: "backup",
              persistentVolumeClaim: { claimName: "pg-backup" },
            },
            {
              name: "ca",
              secret: { defaultMode: 0o400, secretName: `${cluster}-ca` },
            },
            { emptyDir: {}, name: "tmp" },
          ],
        },
      },
    },
  });
};
