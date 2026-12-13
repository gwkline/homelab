// The perf runner (SP-24): all three budgets in one command — the
// bundle sizes, the server soak, the 10k-row table — so CI enforces
// the rebuild's promises with one step, and a human reproduces any
// break with the same command.
import { spawn } from "node:child_process";
import path from "node:path";

const steps = [
  "bundle.ts",
  "soak.ts",
  "fps.ts",
  "production-smoke.ts",
  "production-reliability.ts",
] as const;

// Each step runs as its own process, in order, because determinism is
// the point of a perf run: one step's leak cannot poison the next
// step's measurement.
let failed = false;
for (const step of steps) {
  process.stdout.write(`perf: ${step}\n`);
  const child = spawn(
    process.execPath,
    ["--experimental-strip-types", path.join(import.meta.dirname, step)],
    { stdio: "inherit" },
  );
  // Awaiting the child's own "exit" event is the exit-code boundary;
  // there is no promise-returning API for it in node:child_process.
  // slop: the exit-code boundary is event-shaped by design
  const exit = await new Promise<number>((resolve) => {
    child.on("exit", (code: number | null) => resolve(code ?? 1));
  });
  failed ||= exit !== 0;
}

if (failed) {
  process.stderr.write("perf: a budget broke\n");
  process.exit(1);
}
process.stdout.write("perf: every budget held\n");
