export const namespaceInitialMessage = (state: string) => {
  if (state === "denied") {
    return "Namespace access denied. Retry after access is restored.";
  }
  if (state === "down") {
    return "Namespace inventory is unavailable. Retry the watch.";
  }
  return "Loading namespace inventory…";
};
