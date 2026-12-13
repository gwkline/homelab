// rule: no-set-timeout
export const later = (work: () => void): void => {
  setTimeout(work, 1000);
};
