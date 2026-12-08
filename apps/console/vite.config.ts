import { defineConfig } from "vite";

// slop: vite entry configs are loaded as the default export
export default defineConfig({
  build: { outDir: "dist" },
  root: "web",
  server: {
    // The console server owns /rpc; vite proxies it during development.
    proxy: {
      "/rpc": { target: "http://localhost:8788", ws: true },
    },
  },
});
