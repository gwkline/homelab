import { fileURLToPath } from "node:url";

const page = (name: string) =>
  fileURLToPath(new URL(`../web/${name}`, import.meta.url));

export const makeViteConfig = () => ({
  build: {
    manifest: true,
    outDir: "dist",
    rolldownOptions: {
      input: {
        index: page("index.html"),
        personalTravel: page("personal-travel.html"),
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
