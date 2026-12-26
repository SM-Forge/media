import { expect, test } from "vitest";
import {
  agentChoices,
  AgentChoices,
  changedChoices,
  DEFAULT_AGENT_CHOICES,
} from "../src/index.js";

// PRD FR-PL-11, V12-37.
const mine: AgentChoices = {
  ...DEFAULT_AGENT_CHOICES,
  drawing: {
    ...DEFAULT_AGENT_CHOICES.drawing,
    "claude-cli": { model: "claude-sonnet-5-6", effort: "high" },
  },
};

test("only what the owner changed is kept, and it comes back whole", () => {
  expect(AgentChoices.parse(DEFAULT_AGENT_CHOICES)).toEqual(
    DEFAULT_AGENT_CHOICES,
  );
  expect(changedChoices(DEFAULT_AGENT_CHOICES)).toEqual({});
  const kept = changedChoices(mine);
  expect(kept).toEqual({
    drawing: { "claude-cli": { model: "claude-sonnet-5-6", effort: "high" } },
  });
  expect(agentChoices(kept)).toEqual(mine);
  expect(agentChoices({})).toEqual(DEFAULT_AGENT_CHOICES);
  expect(agentChoices(null)).toEqual(DEFAULT_AGENT_CHOICES);
});

test("a stored model that is offered no more gives way to the recommended one", () => {
  const kept = {
    script: { "claude-cli": { model: "claude-gone-1", effort: "low" } },
    drawing: changedChoices(mine).drawing,
    unknown: {},
  };
  expect(agentChoices(kept)).toEqual(mine);
});

test("one agent's model is not another's", () => {
  const crossed = structuredClone(DEFAULT_AGENT_CHOICES) as unknown as Record<
    string,
    Record<string, { model: string }>
  >;
  crossed.script!["codex-cli"]!.model = "claude-opus-5-6";
  expect(AgentChoices.safeParse(crossed).success).toBe(false);
});
