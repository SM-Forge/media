import {
  AGENT_MODELS,
  AGENT_WORK,
  changedChoices,
  DEFAULT_AGENT_CHOICES,
  EFFORTS,
  WorkChoice,
  type AgentChoices,
  type AgentId,
  type AgentWork,
  type Effort,
} from "@media/schema";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useApi } from "./api.js";
import { Segmented, useUi } from "./ui.js";

const AGENTS = [
  ["claude-cli", "Claude"],
  ["codex-cli", "Codex"],
] as const satisfies readonly (readonly [AgentId, string])[];

const WORK: Record<AgentWork, readonly [title: string, note: string]> = {
  research: ["Research", "Finds the facts and the pictures"],
  script: ["Script", "Writes the story, then reads it again as a viewer"],
  storyboard: ["Storyboard", "Chooses the scenes, the look and the pictures"],
  drawing: ["Drawings", "Draws a scene: the longest runs of a video"],
  sounds: ["Sounds", "Chooses the moments and what plays there"],
  thumbnail: ["Thumbnails", "Makes three options and chooses one"],
  publish_pack: [
    "Publish texts",
    "Writes the title, the posts and the hashtags",
  ],
  trend_scan: ["Trends", "Scores the topics found for a channel"],
  style: ["Style guide", "Writes a STYLE.md from reference videos"],
};

const EFFORT_NAMES: Record<Effort, string> = {
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Very high",
  max: "Maximum",
};

/** The same choices with one of them changed; undefined when it is not one that is offered. */
function withChoice(
  choices: AgentChoices,
  work: AgentWork,
  agent: AgentId,
  change: Record<string, string>,
): AgentChoices | undefined {
  const next = WorkChoice.safeParse({
    ...choices[work],
    [agent]: { ...choices[work][agent], ...change },
  });
  return next.success ? { ...choices, [work]: next.data } : undefined;
}

/** PRD FR-PL-11: the model and the effort of each kind of work, per agent. */
export function Agents({ choices }: { choices: AgentChoices }) {
  const api = useApi();
  const { toast } = useUi();
  const queryClient = useQueryClient();
  const [agent, setAgent] = useState<AgentId>("claude-cli");
  const save = useMutation({
    mutationFn: (agents: AgentChoices) => api.updateSettings({ agents }),
    onSuccess: (saved) => queryClient.setQueryData(["settings"], saved),
    onError: (error) =>
      toast({
        kind: "error",
        text: "The choice did not change",
        detail: error.message,
      }),
  });
  // What was just picked shows at once; a refused one goes back.
  const shown = save.isPending ? save.variables : choices;
  const changed = changedChoices(shown);
  const pick = (work: AgentWork, change: Record<string, string>) => {
    const next = withChoice(shown, work, agent, change);
    if (next) save.mutate(next);
  };
  const name = AGENTS.find(([id]) => id === agent)![1];
  return (
    <section className="card" aria-label="Models">
      <div className="card-head">
        <h2>Models</h2>
        <Segmented
          label="Agent"
          value={agent}
          options={AGENTS}
          onChange={setAgent}
        />
      </div>
      <p className="card-note">
        Which model {name} uses for each kind of work, and how hard it thinks. A
        stronger model or a higher effort uses more of your limit. A change
        counts from the next job. What is recommended is a first guess, not
        compared on real videos yet.
      </p>
      {AGENT_WORK.map((work) => {
        const [title, note] = WORK[work];
        const { model, effort } = shown[work][agent];
        const usual = DEFAULT_AGENT_CHOICES[work][agent];
        const usualName = AGENT_MODELS[agent].find(
          (m) => m.id === usual.model,
        )!.name;
        return (
          <div className="setting agent-work" key={work}>
            <div>
              <b>{title}</b>
              <small>
                {note}
                {changed[work]?.[agent] &&
                  `. Recommended: ${usualName}, ${EFFORT_NAMES[usual.effort].toLowerCase()}`}
              </small>
            </div>
            <span className="agent-picks">
              <select
                className="input"
                name={`model-${work}`}
                aria-label={`${title}: model`}
                value={model}
                disabled={save.isPending}
                onChange={(e) => pick(work, { model: e.target.value })}
              >
                {AGENT_MODELS[agent].map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
              <select
                className="input"
                name={`effort-${work}`}
                aria-label={`${title}: effort`}
                value={effort}
                disabled={save.isPending}
                onChange={(e) => pick(work, { effort: e.target.value })}
              >
                {EFFORTS.map((e) => (
                  <option key={e} value={e}>
                    {EFFORT_NAMES[e]}
                  </option>
                ))}
              </select>
            </span>
          </div>
        );
      })}
      {Object.keys(changed).length > 0 && (
        <div className="setting">
          <div>
            <small>
              What you changed stays as you set it. The rest follows what is
              recommended.
            </small>
          </div>
          <button
            type="button"
            className="btn"
            disabled={save.isPending}
            onClick={() => save.mutate(DEFAULT_AGENT_CHOICES)}
          >
            Use the recommended ones
          </button>
        </div>
      )}
    </section>
  );
}
