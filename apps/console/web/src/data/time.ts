export const localTimestamp = (value: string | null | undefined): string => {
  if (value === null || value === undefined) {
    return "Time unavailable";
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "Time unavailable"
    : date.toLocaleString();
};
