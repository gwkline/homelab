import { board } from "@vercel/board";
import type { Discovery } from "@vercel/board";
import { local } from "@vercel/board/backend-local";
import metadata from "@vercel/board/package.json" with { type: "json" };

import { boardUrl, consoleListener } from "./listeners.ts";

// Each listener is reachable only by its named workload under the matching
// NetworkPolicies. Never take a principal or a permission ceiling from a pod.
export const makeBoard = (dir?: string) => {
  const backend = local(dir ? { dir } : { memory: true });
  const canonical = boardUrl(consoleListener.port);
  const team = board({
    authenticate: ({ headers }) => {
      const handle = headers.get("x-homelab-actor");
      return handle
        ? { handle, id: `homelab:user:${handle}`, kind: "person" }
        : null;
    },
    backend,
    url: canonical,
  });
  return {
    close: () => backend.close(),
    serve: (request: Request, actor: string, url = canonical) => {
      const headers = new Headers(request.headers);
      headers.delete("authorization");
      headers.set("x-homelab-actor", actor);
      headers.set("x-board-can", "*=read,post,react,label");
      // Discovery must advertise this workload's own port. The backend
      // allows one binding per store, and the CLI rejects any other URL.
      if (
        request.method === "GET" &&
        new URL(request.url).pathname.replace(/\/$/u, "") === "/api/board"
      ) {
        const discovery: Discovery = {
          audience: url,
          project_id: null,
          sync: [],
          team_id: null,
          url,
          version: metadata.version,
        };
        return Promise.resolve(Response.json(discovery));
      }
      return team.fetch(new Request(request, { headers }));
    },
  };
};
