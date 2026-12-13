// Kubernetes timestamps are compared against the snapshot that carried them,
// so stale reads keep their original age.
export const ageOf = (iso: string, asOf: string | null): string => {
  if (asOf === null) {
    return "—";
  }
  const age = new Date(asOf).getTime() - new Date(iso).getTime();
  if (!Number.isFinite(age)) {
    return "Unknown";
  }
  const minutes = Math.max(0, Math.floor(age / 60_000));
  if (minutes < 60) {
    return `${minutes}m`;
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return `${hours}h`;
  }
  return `${Math.floor(hours / 24)}d`;
};
