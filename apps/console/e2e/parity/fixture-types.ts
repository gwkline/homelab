export interface ConsoleServer {
  readonly close: () => Promise<void>;
  readonly url: string;
}

export interface WorkerFixtures {
  readonly console: ConsoleServer;
  readonly deniedConsole: ConsoleServer;
  readonly eventsDeniedConsole: ConsoleServer;
  readonly ingressesDeniedConsole: ConsoleServer;
  readonly logsDeniedConsole: ConsoleServer;
  readonly namespaceDeniedConsole: ConsoleServer;
  readonly servicesDeniedConsole: ConsoleServer;
  readonly jobsDeniedConsole: ConsoleServer;
  readonly cronJobsDeniedConsole: ConsoleServer;
  readonly knowledgeDeniedConsole: ConsoleServer;
  readonly knowledgeUnconfiguredConsole: ConsoleServer;
}

export interface TestFixtures {
  readonly hermesAgentConsole: ConsoleServer;
  readonly localDiskConsole: () => Promise<ConsoleServer>;
  readonly storageConsole: (
    state: "denied" | "empty" | "failed" | "partial" | "unavailable"
  ) => Promise<ConsoleServer>;
}
