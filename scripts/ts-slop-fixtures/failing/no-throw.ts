// rule: no-throw
export const boom = (): string => {
  throw new Error("no typed error channel");
};
