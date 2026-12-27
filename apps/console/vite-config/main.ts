export const makeViteConfig = () => ({
  build: { manifest: true, outDir: "dist" },
  root: "web",
  server: {
    // The console server owns /rpc; vite proxies it during development.
    proxy: {
      "/api/personal": { target: "http://localhost:8788" },
      "/api/photos": { target: "http://localhost:8788" },
      "/rpc": { target: "http://localhost:8788", ws: true },
    },
  },
});
