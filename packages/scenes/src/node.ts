import { fileURLToPath } from "node:url";

// Node-only helpers (`@media/scenes/node`): never imported by a browser bundle.

/**
 * The Remotion bundle of `render/root.tsx`, built with the package
 * (`npm run build -w @media/scenes`), so the worker renders without
 * bundling at run time. Works from `src/` and from `dist/`.
 */
export function renderBundleDir(): string {
  return fileURLToPath(new URL("../dist/bundle/", import.meta.url));
}
