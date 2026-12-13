// rule: complexity
export const tangle = (a: boolean, b: boolean, c: boolean): number => {
  if (a && b && c) {
    return 1;
  }
  if (a || b || c) {
    return 2;
  }
  if (a && !b) {
    return 3;
  }
  if (!a || !b) {
    return 4;
  }
  if (c && a) {
    return 5;
  }
  if (b || c) {
    return 6;
  }
  if (a || b) {
    return 7;
  }
  return 0;
};
