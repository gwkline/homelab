// rule: no-try-catch
export const guarded = (): string => {
  try {
    return "done";
  } catch {
    return "failed";
  }
};
