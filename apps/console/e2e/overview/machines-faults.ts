import type { Page, WebSocketRoute } from "playwright/test";

const requests = (frame: string, tags: ReadonlySet<string>) =>
  [...tags].find((tag) => frame.includes(`"tag":"${tag}"`));

// Sits between the browser and the fixture server so a journey can hold
// individual RPCs, drop the connection, or fail a handler.
export const faults = async (page: Page) => {
  const held = new Set<string>();
  const broken = new Set<string>();
  const queue: { tag: string; fail: () => void; send: () => void }[] = [];
  const sockets = new Set<WebSocketRoute>();
  const sent = new Map<string, { id: string; socket: WebSocketRoute }>();
  const die = (socket: WebSocketRoute, id: string) =>
    socket.send(
      `{"_tag":"Exit","exit":{"_tag":"Failure","cause":[{"_tag":"Die","defect":"synthetic failure"}]},"requestId":${id}}\n`
    );
  let down = false;
  await page.routeWebSocket("**/rpc", async (socket) => {
    if (down) {
      await socket.close();
      return;
    }
    sockets.add(socket);
    const server = socket.connectToServer();
    socket.onMessage((message) => {
      const frame = String(message);
      const hold = requests(frame, held);
      const id = /"id":(?<id>"[^"]*"|\d+)/u.exec(frame)?.groups?.["id"] ?? "";
      const tag = /"tag":"(?<tag>\w+)"/u.exec(frame)?.groups?.["tag"];
      if (tag !== undefined) {
        sent.set(tag, { id, socket });
      }
      if (requests(frame, broken) !== undefined) {
        die(socket, id);
      } else if (hold === undefined) {
        server.send(frame);
      } else {
        queue.push({
          fail: () => die(socket, id),
          send: () => server.send(frame),
          tag: hold,
        });
      }
    });
  });
  return {
    break: (tag: string) => broken.add(tag),
    // Fails a request that has already answered, such as an open stream.
    crash: (tag: string) => {
      const request = sent.get(tag);
      if (request !== undefined) {
        die(request.socket, request.id);
      }
    },
    disconnect: async () => {
      down = true;
      queue.length = 0;
      await Promise.all([...sockets].map((socket) => socket.close()));
      sockets.clear();
    },
    // Crashes the handler of every request being held.
    failHeld: (tag: string) => {
      for (const request of queue.filter((entry) => entry.tag === tag)) {
        request.fail();
      }
    },
    hold: (...tags: string[]) => {
      for (const tag of tags) {
        held.add(tag);
      }
    },
    reconnect: () => {
      down = false;
      held.clear();
    },
    release: (tag: string) => {
      held.delete(tag);
      for (const request of queue.filter((entry) => entry.tag === tag)) {
        request.send();
      }
    },
    repair: () => broken.clear(),
  };
};
