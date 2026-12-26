import process from "node:process";

switch (process.argv[2]) {
  case "ingest": {
    await import("./ingest.ts");
    break;
  }
  case "retrieval": {
    await import("./retrieval.ts");
    break;
  }
  default: {
    console.error("Usage: knowledge <ingest|retrieval>");
    process.exitCode = 1;
  }
}
