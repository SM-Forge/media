import js from "@eslint/js";
import tseslint from "typescript-eslint";

// Mono-repo boundaries (TRD §3). A violation fails `npm run lint`, and
// test/boundaries.test.ts proves it.
const spikes = {
  group: ["**/spikes/**"],
  message:
    "spikes/ is Phase 0 throw-away code; apps and packages never import it (TRD §12).",
};
const apps = {
  group: [
    "@media/studio",
    "@media/studio/*",
    "@media/worker",
    "@media/worker/*",
    "**/apps/**",
  ],
  message: "packages/* must not import from apps/* (TRD §3).",
};
const studioFromWorker = {
  group: [
    "@media/studio",
    "@media/studio/*",
    "**/apps/studio/**",
    "**/studio/src/**",
  ],
  message:
    "apps/worker must not import Studio code; share code through packages/* (TRD §3).",
};
const workerFromStudio = {
  group: [
    "@media/worker",
    "@media/worker/*",
    "**/apps/worker/**",
    "**/worker/src/**",
  ],
  message:
    "apps/studio must not import worker code; share code through packages/* (TRD §3).",
};
const serverFromWeb = {
  group: [
    "../*",
    "node:*",
    "fastify",
    "pg",
    "pg-boss",
    "drizzle-orm",
    "drizzle-orm/*",
    "@aws-sdk/*",
  ],
  message:
    "apps/studio/src/web is the browser app: it imports its own files and packages/* only; server code and Node APIs stay out of the bundle.",
};
const restrict = (...patterns) => ({
  "no-restricted-imports": ["error", { patterns }],
});

export default tseslint.config(
  {
    ignores: [
      "**/dist",
      "**/coverage",
      "**/node_modules",
      "**/.venv",
      "spikes/**",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  { files: ["packages/**/*.{ts,tsx,js}"], rules: restrict(apps, spikes) },
  {
    files: ["apps/worker/**/*.{ts,tsx,js}"],
    rules: restrict(studioFromWorker, spikes),
  },
  {
    files: ["apps/studio/**/*.{ts,tsx,js}"],
    rules: restrict(workerFromStudio, spikes),
  },
  {
    files: ["apps/studio/src/web/**/*.{ts,tsx}"],
    rules: restrict(workerFromStudio, spikes, serverFromWeb),
  },
);
