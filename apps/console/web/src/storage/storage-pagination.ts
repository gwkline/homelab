export const pageNumberOf = (raw?: string): number => {
  if (raw === undefined || !/^[1-9]\d*$/u.test(raw)) {
    return 1;
  }
  const value = Number(raw);
  return Number.isSafeInteger(value) ? value : 1;
};

export const pageSizeOf = (raw?: string): number =>
  raw === "10" || raw === "25" || raw === "50" || raw === "100"
    ? Number(raw)
    : 25;

export const pageCountOf = (count: number, size: number): number =>
  Math.ceil(count / size) >= 1 ? Math.ceil(count / size) : 1;
