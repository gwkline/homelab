import { serve } from "@hono/node-server";

import { makeBoard } from "./board.ts";
import { agents, consoleListener, boardUrl } from "./listeners.ts";

const home = makeBoard("/data/home");
const work = makeBoard("/data/work");

for (const { app, namespace, port } of agents) {
  const team = namespace === "work" ? work : home;
  serve({ fetch: (request) => team.serve(request, app, boardUrl(port)), port });
}

// Only Console can reach this port. It supplies the authenticated caller alias.
serve({
  fetch: (request) => {
    const actor = request.headers.get("x-console-actor");
    const scope = request.headers.get("x-console-board");
    if (!actor || (scope !== "home" && scope !== "work")) {
      return new Response(null, { status: 403 });
    }
    return (scope === "home" ? home : work).serve(request, `console-${actor}`);
  },
  port: consoleListener.port,
});
