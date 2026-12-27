import { fileURLToPath } from "node:url";

import type { UserConfig } from "vite";

const page = (name: string) =>
  fileURLToPath(new URL(`../web/${name}`, import.meta.url));

export const makeViteConfig = (): UserConfig => ({
  build: {
    manifest: true,
    outDir: "dist",
    rolldownOptions: {
      input: {
        index: page("index.html"),
        personalTravel: page("personal-travel.html"),
      },
      output: {
        assetFileNames: "assets/[hash][extname]",
        chunkFileNames: "assets/[hash].js",
        codeSplitting: {
          groups: [
            // Keep shared startup code separate from dependencies only used by lazy routes.
            {
              minShareCount: 2,
              name: "initial",
              priority: 10,
              tags: ["$initial"],
            },
            {
              includeDependenciesRecursively: false,
              minShareCount: 2,
              name: "shared",
            },
          ],
        },
        entryFileNames: "assets/[hash].js",
      },
    },
  },
  root: "web",
  server: {
    // The console server owns /rpc; vite proxies it during development.
    proxy: {
      "/api/personal": { target: "http://localhost:8788" },
      "/api/personal-travel": { target: "http://localhost:8788" },
      "/api/photos": { target: "http://localhost:8788" },
      "/rpc": { target: "http://localhost:8788", ws: true },
    },
  },
});
