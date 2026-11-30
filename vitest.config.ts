import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    // Zelfde alias als "paths" in tsconfig.json: "@/..." = projectmap.
    alias: { "@": fileURLToPath(new URL(".", import.meta.url)) },
  },
});
