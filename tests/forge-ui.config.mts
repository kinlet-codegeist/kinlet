import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { fileURLToPath } from "node:url";

export default defineConfig({
  plugins: [react()],
  cacheDir: "node_modules/.cache/kinlet-forge-ui-vite",
  resolve: {
    alias: {
      "@forge/bridge": fileURLToPath(
        new URL("./fixtures/forge-bridge.ts", import.meta.url),
      ),
    },
  },
  server: { host: "127.0.0.1", port: 15176, strictPort: true },
});
