export const formatBytes = (value: number): string => {
  if (!Number.isFinite(value)) {
    return "Unknown";
  }
  const absolute = Math.abs(value);
  if (absolute < 1024) {
    return `${value.toFixed(0)} B`;
  }
  const units = ["KiB", "MiB", "GiB", "TiB", "PiB"];
  let scaled = absolute;
  let index = -1;
  while (scaled >= 1024 && index < units.length - 1) {
    scaled /= 1024;
    index += 1;
  }
  const sign = value < 0 ? "−" : "";
  return `${sign}${scaled.toFixed(1)} ${units[index]}`;
};
