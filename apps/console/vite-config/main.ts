import path from "node:path";
import { fileURLToPath } from "node:url";

const webRoot = fileURLToPath(new URL("../web", import.meta.url));

export const makeViteConfig = () => ({
  build: {
    manifest: true,
    outDir: "dist",
    rollupOptions: {
      input: {
        index: path.join(webRoot, "index.html"),
        personalDesk: path.join(webRoot, "personal-desk.html"),
      },
    },
  },
  root: "web",
  server: {
    // The console server owns /rpc; vite proxies it during development.
    proxy: {
      "/api/photos": { target: "http://localhost:8788" },
      "/rpc": { target: "http://localhost:8788", ws: true },
    },
  },
});
