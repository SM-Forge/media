import { defaultClientConditions, defineConfig } from "vite";
import {
  PRODUCT_DESCRIPTION,
  PRODUCT_NAME,
} from "../../packages/schema/src/product.js";
import { phoneMedia } from "./src/web/phone-media.js";

/** What the browser needs to install the Studio as an app. */
const MANIFEST = {
  name: PRODUCT_NAME,
  short_name: PRODUCT_NAME,
  description: PRODUCT_DESCRIPTION,
  id: "/",
  start_url: "/inbox",
  scope: "/",
  display: "standalone",
  background_color: "#09090a",
  theme_color: "#09090a",
  icons: [192, 512].flatMap((size) =>
    ["any", "maskable"].map((purpose) => ({
      src: `/icon-${size}.png`,
      sizes: `${size}x${size}`,
      type: "image/png",
      purpose,
    })),
  ),
};

// The web app (TRD §2). `npm run build` writes it to dist/web, which the
// Studio serves from the same container as the API. `npm run dev:web` serves
// it with hot reload and forwards /api to a Studio on port 8080.
export default defineConfig({
  resolve: { conditions: ["source", ...defaultClientConditions] },
  plugins: [
    {
      name: "product-name",
      transformIndexHtml: (html) =>
        html
          .replaceAll("%PRODUCT_NAME%", PRODUCT_NAME)
          .replaceAll("%DESCRIPTION%", PRODUCT_DESCRIPTION),
      generateBundle() {
        this.emitFile({
          type: "asset",
          fileName: "site.webmanifest",
          source: JSON.stringify(MANIFEST, null, 2),
        });
      },
    },
  ],
  css: { postcss: { plugins: [phoneMedia] } },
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
