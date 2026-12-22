import { expect, test } from "vitest";
import { AGENT_IDS, DEFAULT_AGENT_ORDER } from "../src/index.js";

test("default order tries Claude first, then Codex", () => {
  expect(DEFAULT_AGENT_ORDER).toEqual(["claude-cli", "codex-cli"]);
  expect(AGENT_IDS).toHaveLength(2);
});
