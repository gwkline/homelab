export const httpUrl = (value: string | null): URL | null => {
  if (value === null) {
    return null;
  }
  const url = URL.parse(value);
  return url?.protocol === "https:" || url?.protocol === "http:" ? url : null;
};
