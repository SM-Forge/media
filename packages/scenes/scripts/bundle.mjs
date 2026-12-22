// Bundles render/root.tsx for the final render (V1-20) into dist/bundle,
// so the worker never bundles at run time.
import console from "node:console";
import { fileURLToPath, URL } from "node:url";
import { bundle } from "@remotion/bundler";

const at = (p) => fileURLToPath(new URL(p, import.meta.url));
await bundle({
  entryPoint: at("../render/root.tsx"),
  outDir: at("../dist/bundle"),
  enableCaching: false,
  onProgress: () => undefined,
  // Same resolution as TypeScript and the snapshot tests: `.js` imports name
  // `.ts(x)` sources, and workspace packages resolve to their sources.
  webpackOverride: (config) => ({
    ...config,
    resolve: {
      ...config.resolve,
      extensionAlias: { ".js": [".ts", ".tsx", ".js"] },
      conditionNames: ["source", "import", "browser", "default"],
    },
  }),
});
console.log("bundle: dist/bundle");
