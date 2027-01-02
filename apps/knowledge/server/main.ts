import process from "node:process";

switch (process.argv[2]) {
  case "backlog": {
    await import("./backlog-cli.ts");
    break;
  }
  case "backfill": {
    await import("./backfill.ts");
    break;
  }
  case "ingest": {
    await import("./ingest.ts");
    break;
  }
  case "personal-publish": {
    await import("./personal-publish.ts");
    break;
  }
  case "reconcile": {
    await import("./reconcile.ts");
    break;
  }
  case "retrieval": {
    await import("./retrieval.ts");
    break;
  }
  default: {
    console.error(
      "Usage: knowledge <backfill|backlog|ingest|personal-publish|reconcile|retrieval>"
    );
    process.exitCode = 1;
  }
}
