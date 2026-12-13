export const ariaSortOf = (active: boolean, direction: number) => {
  if (!active) {
    return "none";
  }
  return direction > 0 ? "ascending" : "descending";
};
