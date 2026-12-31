import process from "node:process";

import { runBacklogCli } from "./backlog-client.ts";

process.exitCode = await runBacklogCli(process.argv.slice(3), process.env);
