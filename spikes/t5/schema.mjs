// Draft Storyboard schema (TRD §4.3) plus the agent output shapes for T5.
import { z } from "zod";
import { byRef, SCENES, ref } from "./catalogue.mjs";

export const Word = z.object({
  text: z.string().min(1),
  startMs: z.number().int().min(0),
  endMs: z.number().int().min(0),
  highlight: z.boolean(),
});

export const SceneUse = z.object({
  id: z.string().min(1),
  scene: z.string().regex(/^[a-z][a-z0-9-]*@[1-9]\d*$/),
  startMs: z.number().int().min(0),
  endMs: z.number().int().min(1),
  props: z.unknown(),
});

export const Storyboard = z
  .object({
    schemaVersion: z.literal(1),
    channelId: z.string().min(1),
    language: z.enum(["en", "fr"]),
    width: z.literal(1080),
    height: z.literal(1920),
    fps: z.literal(30),
    audio: z.object({
      assetId: z.string().min(1),
      durationMs: z.number().int().positive(),
    }),
    captions: z.object({ style: z.string().min(1), words: z.array(Word) }),
    scenes: z.array(SceneUse).min(1),
    music: z.object({ item: z.string(), gainDb: z.number() }).optional(),
  })
  .superRefine((sb, ctx) => {
    const issue = (message, path = ["scenes"]) =>
      ctx.addIssue({ code: "custom", message, path });
    let cursor = 0;
    sb.scenes.forEach((s, i) => {
      if (s.startMs !== cursor)
        issue(
          `scene ${i} (${s.id}) starts at ${s.startMs} ms, expected ${cursor} ms (scenes must be contiguous from 0)`,
          ["scenes", i, "startMs"],
        );
      cursor = s.endMs;
      const def = byRef.get(s.scene);
      if (!def)
        return issue(`scene ${i} uses unknown scene "${s.scene}"`, [
          "scenes",
          i,
          "scene",
        ]);
      const d = s.endMs - s.startMs;
      if (d < def.minMs || d > def.maxMs)
        issue(
          `scene ${i} (${s.scene}) lasts ${d} ms, allowed ${def.minMs}–${def.maxMs} ms`,
          ["scenes", i],
        );
      const p = def.propsSchema.safeParse(s.props);
      if (!p.success)
        issue(
          `scene ${i} (${s.scene}) props invalid: ${p.error.issues.map((x) => `${x.path.join(".")} ${x.message}`).join("; ")}`,
          ["scenes", i, "props"],
        );
    });
    if (cursor !== sb.audio.durationMs)
      issue(
        `scenes end at ${cursor} ms, expected audio.durationMs ${sb.audio.durationMs} ms`,
      );
    let prev = 0;
    sb.captions.words.forEach((w, i) => {
      if (w.startMs < prev || w.endMs < w.startMs)
        issue(`caption word ${i} is not monotonic`, ["captions", "words", i]);
      if (w.endMs > sb.audio.durationMs)
        issue(`caption word ${i} ends after the audio`, [
          "captions",
          "words",
          i,
        ]);
      prev = w.endMs;
    });
  });

// Script step output (PRD FR-SC-1, FR-SC-2).
export const ScriptOutput = z
  .object({
    hooks: z
      .array(
        z.object({ text: z.string().min(1).max(120), why: z.string().min(1) }),
      )
      .min(2)
      .max(3),
    chosenHook: z.number().int().min(0).max(2),
    rationale: z.string().min(1),
    sections: z
      .array(
        z.object({
          kind: z.enum(["hook", "context", "point", "outcome", "cta"]),
          text: z.string().min(1),
        }),
      )
      .min(5)
      .max(9),
  })
  .superRefine((s, ctx) => {
    if (s.chosenHook >= s.hooks.length)
      ctx.addIssue({
        code: "custom",
        message: "chosenHook out of range",
        path: ["chosenHook"],
      });
    const kinds = s.sections.map((x) => x.kind);
    if (kinds[0] !== "hook")
      ctx.addIssue({
        code: "custom",
        message: "first section must be the hook",
        path: ["sections"],
      });
    if (kinds.at(-1) !== "cta")
      ctx.addIssue({
        code: "custom",
        message: "last section must be the CTA",
        path: ["sections"],
      });
    if (kinds.filter((k) => k === "point").length !== 3)
      ctx.addIssue({
        code: "custom",
        message: "exactly 3 point sections",
        path: ["sections"],
      });
  });

// Storyboard step output: only the scenes; the worker adds audio and captions.
export const StoryboardAgentOutput = z.object({
  rationale: z.string().min(1),
  scenes: z.array(SceneUse).min(1),
});

/** JSON Schemas handed to the CLIs (structured output). Strict-mode friendly. */
export function scriptJsonSchema() {
  return {
    type: "object",
    additionalProperties: false,
    required: ["hooks", "chosenHook", "rationale", "sections"],
    properties: {
      hooks: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["text", "why"],
          properties: { text: { type: "string" }, why: { type: "string" } },
        },
      },
      chosenHook: { type: "integer" },
      rationale: { type: "string" },
      sections: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["kind", "text"],
          properties: {
            kind: {
              type: "string",
              enum: ["hook", "context", "point", "outcome", "cta"],
            },
            text: { type: "string" },
          },
        },
      },
    },
  };
}

export function storyboardJsonSchema() {
  const variants = SCENES.map((s) => {
    const props = z.toJSONSchema(s.propsSchema, {
      io: "input",
      unrepresentable: "any",
    });
    stripForStrict(props);
    return {
      type: "object",
      additionalProperties: false,
      required: ["id", "scene", "startMs", "endMs", "props"],
      properties: {
        id: { type: "string" },
        scene: { type: "string", enum: [ref(s)] },
        startMs: { type: "integer" },
        endMs: { type: "integer" },
        props,
      },
    };
  });
  return {
    type: "object",
    additionalProperties: false,
    required: ["rationale", "scenes"],
    properties: {
      rationale: { type: "string" },
      scenes: { type: "array", items: { anyOf: variants } },
    },
  };
}

// Structured-output strict modes reject length/count keywords; Zod checks them after.
function stripForStrict(node) {
  if (!node || typeof node !== "object") return;
  for (const k of [
    "$schema",
    "minLength",
    "maxLength",
    "minItems",
    "maxItems",
    "pattern",
    "format",
  ])
    delete node[k];
  if (node.type === "object") {
    node.additionalProperties = false;
    node.required = Object.keys(node.properties ?? {});
  }
  for (const v of Object.values(node))
    if (typeof v === "object")
      Array.isArray(v) ? v.forEach(stripForStrict) : stripForStrict(v);
}
