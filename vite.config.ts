import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
/** Builds the web app into dist/web, which the server serves. */
export default defineConfig({ root: "src/web", plugins: [react()], build: { outDir: "../../dist/web", emptyOutDir: true, chunkSizeWarningLimit: 1600 } });
