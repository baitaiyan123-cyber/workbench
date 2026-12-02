import { defineConfig } from "vite";

export default defineConfig({
  publicDir: "public",
  build: {
    outDir: "dist/main",
    emptyOutDir: true,
    lib: { entry: "src/main/index.ts", formats: ["es"], fileName: () => "index.js" },
    rollupOptions: { external: ["electron", /^node:/] },
  },
});
