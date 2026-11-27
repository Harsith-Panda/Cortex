import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// Client root is src/web so the Express process can mount Vite in middleware
// mode and `vite build` still emits one dist/ for `npm start`.
export default defineConfig({
  root: path.resolve("src/web"),
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": path.resolve("src/web"),
    },
  },
  build: {
    outDir: path.resolve("dist"),
    emptyOutDir: true,
  },
});
