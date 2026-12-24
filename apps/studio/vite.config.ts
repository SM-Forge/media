import { defaultClientConditions, defineConfig } from "vite";
import { PRODUCT_NAME } from "../../packages/schema/src/product.js";

// The web app (TRD §2). `npm run build` writes it to dist/web, which the
// Studio serves from the same container as the API. `npm run dev:web` serves
// it with hot reload and forwards /api to a Studio on port 8080.
export default defineConfig({
  resolve: { conditions: ["source", ...defaultClientConditions] },
  plugins: [
    {
      name: "product-name",
      transformIndexHtml: (html) =>
        html.replaceAll("%PRODUCT_NAME%", PRODUCT_NAME),
    },
  ],
  oxc: { jsx: { runtime: "automatic" } },
  build: {
    outDir: "dist/web",
    emptyOutDir: true,
    rolldownOptions: {
      // TanStack marks its modules "use client" for React Server Components;
      // this app has none, so the directive is moot. Every other warning stays.
      onwarn(warning, warn) {
        if (warning.code !== "MODULE_LEVEL_DIRECTIVE") warn(warning);
      },
    },
  },
  server: {
    host: "127.0.0.1",
    proxy: { "/api": "http://127.0.0.1:8080" },
  },
});
