// The Service, network policies, agent environments and HTTP server must
// agree on this mapping. A workload's listener determines its identity.
export const consoleListener = {
  app: "console",
  namespace: "agents",
  port: 8900,
};
export const agents = [
  { app: "hermes", namespace: "agents", port: 8901 },
  { app: "t3code", namespace: "agents", port: 8902 },
  { app: "t3code-desktop", namespace: "agents", port: 8903 },
  { app: "work-t3code", namespace: "work", port: 8904 },
  { app: "work-t3code-desktop", namespace: "work", port: 8905 },
] as const;
export const boardUrl = (port: number) =>
  `http://console-board.agents.svc:${port}/api/board`;
export const agentBoard = (app: (typeof agents)[number]["app"]) => {
  const listener = agents.find((agent) => agent.app === app);
  if (!listener) {
    throw new Error(`Missing Board listener for ${app}`);
  }
  return { name: "BOARD_URL", value: boardUrl(listener.port) };
};
