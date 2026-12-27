export const makeViteConfig = () => ({
  build: {
    manifest: true,
    outDir: "dist",
    rollupOptions: {
      input: {
        index: "web/index.html",
        personalDesk: "web/personal-desk.html",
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
