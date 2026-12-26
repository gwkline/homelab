import process from "node:process";

switch (process.argv[2]) {
  case "backfill": {
    await import("./backfill.ts");
    break;
  }
  case "ingest": {
    await import("./ingest.ts");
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
    console.error("Usage: knowledge <backfill|ingest|reconcile|retrieval>");
    process.exitCode = 1;
  }
}
