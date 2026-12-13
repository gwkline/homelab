import { defineConfig } from "vite";

import { makeViteConfig } from "./vite-config/main.ts";

// slop: vite entry configs are loaded as the default export
export default defineConfig(() => makeViteConfig());
