import { defineProject } from "vitest/config";

// Shared by every workspace: resolve sibling packages to their TypeScript
// sources (the "source" export condition), so tests never need a build first.
export function workspaceProject(name: string) {
  return defineProject({
    resolve: { conditions: ["source"] },
    ssr: { resolve: { conditions: ["source"] } },
    test: { name, include: ["test/**/*.test.{ts,tsx}"] },
  });
}
