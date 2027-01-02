import type { ConsoleServer } from "../parity/fixture-types.ts";
import { startConsole, test as base } from "../parity/harness.ts";

// A console of its own: the shared one has no Photos owner.
export const test = base.extend<object, { readonly library: ConsoleServer }>({
  library: [
    async ({ browserName: _browserName }, use) => {
      const { env } = process;
      const previous = env.CONSOLE_PHOTOS_OWNER;
      env.CONSOLE_PHOTOS_OWNER = "fixture";
      // The server inherits the environment as it is spawned.
      const starting = startConsole();
      if (previous === undefined) {
        delete env.CONSOLE_PHOTOS_OWNER;
      } else {
        env.CONSOLE_PHOTOS_OWNER = previous;
      }
      const server = await starting;
      await use(server);
      await server.close();
    },
    { scope: "worker" },
  ],
});

export const fixturePhoto = (id: number) =>
  `[data-photo-id="b0000000-0000-4000-8000-${String(id).padStart(12, "0")}"]`;
