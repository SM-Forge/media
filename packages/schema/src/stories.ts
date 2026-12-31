/**
 * How videos tell their subject (PRD FR-SC-2, FR-SC-4): families the script
 * agent chooses from, so no two videos in a row follow one recipe. Each member
 * was written to serve several of ten very different subjects (a science
 * question, a disaster, money, a person, a tool, a mystery, a how-to, an
 * animal, a debate, an app), never one example.
 */

/** What a section of a script does. The hook opens, the call to action closes. */
export const SECTION_KINDS = [
  "hook",
  "context",
  "event",
  "point",
  "doubt",
  "proof",
  "turn",
  "reveal",
  "outcome",
  "cta",
] as const;
export type SectionKind = (typeof SECTION_KINDS)[number];

/** What the owner reads for each. */
export const SECTION_LABELS: Record<SectionKind, string> = {
  hook: "Hook",
  context: "Context",
  event: "What happens",
  point: "Point",
  doubt: "The doubt",
  proof: "The proof",
  turn: "The turn",
  reveal: "The answer",
  outcome: "Outcome",
  cta: "Call to action",
};

/** What each kind between the hook and the call to action is for. */
export const SECTION_ROLES = {
  context: "what the viewer must know, or believes, for the rest to matter",
  event: "something happens",
  point: "one step, item, argument or clue",
  doubt: "the strongest reason to disbelieve what was just said",
  proof: "what shows it is true: a test, a source, a result",
  turn: "the moment the story changes direction",
  reveal: "the answer, or what was held back",
  outcome: "what it led to, or what the viewer has now; never a new subject",
} as const satisfies Partial<Record<SectionKind, string>>;

export const STORY_SHAPES = [
  "rescue",
  "chain",
  "twist",
  "origin",
  "mystery",
  "broken_belief",
  "claim_and_doubt",
  "live_proof",
  "pattern",
  "countdown",
  "scale",
  "versus",
  "how_to",
  "declaration",
] as const;
export type StoryShape = (typeof STORY_SHAPES)[number];

export interface Story {
  /** What the owner reads. */
  label: string;
  /** When a subject calls for it, and when it does not. */
  fits: string;
  /** How it moves. */
  beats: string;
  /** The sections it cannot do without, in this order; others may come between. */
  spine: readonly SectionKind[];
}

export const STORIES: Record<StoryShape, Story> = {
  rescue: {
    label: "A rescue",
    fits: "something was breaking or about to be lost, and someone acted. Not when nobody acted.",
    beats:
      "Start when it goes wrong. What is at stake, the attempt, the obstacle that nearly ends it, whether it worked. Do not give the ending away early.",
    spine: ["event", "turn", "outcome"],
  },
  chain: {
    label: "A chain of events",
    fits: "a small cause led, link by link, to something nobody expected.",
    beats:
      "Start with the small thing, or with the absurd result. Each link causes the next: say so with `so` and `because of that`. End on the last link.",
    spine: ["event", "event", "outcome"],
  },
  twist: {
    label: "A story with a twist",
    fits: "the facts hold a true surprise that changes how everything before it reads.",
    beats:
      "Tell it straight and let the viewer guess wrong, without lying to them. The twist comes in the last third, in one short sentence.",
    spine: ["event", "turn"],
  },
  origin: {
    label: "Where it came from",
    fits: "something familiar has a beginning few people know.",
    beats:
      "Start at the beginning, before anyone knew what it would become: the first small version, what nearly stopped it, what it is now.",
    spine: ["event", "turn", "outcome"],
  },
  mystery: {
    label: "A mystery",
    fits: "a strange fact asks for an explanation, solved or not.",
    beats:
      "The strange fact, then the clues one at a time, each ruling something out. The answer comes late; when nobody knows it, say so plainly and give the best guess as a guess.",
    spine: ["point", "point", "reveal"],
  },
  broken_belief: {
    label: "A belief that breaks",
    fits: "most viewers really believe something the facts contradict. Never invent a belief to break.",
    beats:
      "Say the belief as fairly as someone who holds it. Break it with one fact. Then what is true instead, and why the wrong idea was so easy to believe.",
    spine: ["context", "turn", "proof"],
  },
  claim_and_doubt: {
    label: "A claim, a doubt, the proof",
    fits: "a claim sounds exaggerated and can be shown to be true, or partly true.",
    beats:
      "Make the claim. Raise the objection a clever viewer has right now, at its strongest. Answer it with proof, and say what stays uncertain.",
    spine: ["point", "doubt", "proof"],
  },
  live_proof: {
    label: "The video proves it",
    fits: "the viewer can see, hear, feel or try it while watching. Not when it needs anything they do not have at hand.",
    beats:
      "Have the viewer do or notice one small thing. Then tell them what just happened to them, and why.",
    spine: ["point", "proof", "reveal"],
  },
  pattern: {
    label: "A pattern that builds",
    fits: "several true cases share something that is not obvious at first.",
    beats:
      "The cases come fast, each shorter or stranger than the last, with the same turn of phrase. Then what they have in common, which is the point.",
    spine: ["point", "point", "point", "reveal"],
  },
  countdown: {
    label: "A countdown",
    fits: "there are several items with a real order, or a clock that was running.",
    beats:
      "Count towards the strongest one, or towards the moment it ends. Each step raises the stakes. The last one earns the wait. Count aloud only with numbers the facts hold; `next`, `closer` or `last` also count.",
    spine: ["point", "point", "point", "reveal"],
  },
  scale: {
    label: "A number made real",
    fits: "one true number is too big, too small or too odd to feel.",
    beats:
      "Make the number felt in steps, from something the viewer can hold up to the whole. One number is the hero; the others only serve it.",
    spine: ["point", "point", "reveal"],
  },
  versus: {
    label: "Two sides",
    fits: "there are two real sides, ways or rivals, and the choice matters.",
    beats:
      "Give each side its best case, so that the viewer changes their mind once. Then who wins, and when the other one does. Fair to both.",
    spine: ["point", "turn", "point", "outcome"],
  },
  how_to: {
    label: "How to do it",
    fits: "the viewer can do it themselves today. Not to explain how something works.",
    beats:
      "Show the result first. Then only the steps that matter, each with the mistake people make at it. End on what they can do now that they could not before.",
    spine: ["point", "point", "outcome"],
  },
  declaration: {
    label: "A declaration",
    fits: "there is an honest reason to love, defend or be angry at the thing.",
    beats:
      "Take a side in the first line. The small reasons come first, quickly. The real reason comes last and is worth more than all the others.",
    spine: ["point", "point", "reveal"],
  },
};

export const HOOK_KINDS = [
  "event",
  "contradiction",
  "false_belief",
  "number",
  "stakes",
  "close_to_you",
  "voice",
  "order",
  "result",
  "gap",
] as const;
export type HookKind = (typeof HOOK_KINDS)[number];

export const HOOKS: Record<HookKind, { label: string; how: string }> = {
  event: {
    label: "Something happened",
    how: "a person or a thing did something, told as it happens",
  },
  contradiction: {
    label: "Contradiction",
    how: "two true things that should not go together",
  },
  false_belief: {
    label: "False belief",
    how: "denies, in one flat statement, something the viewer believes",
  },
  number: {
    label: "A number",
    how: "one true number, with what makes it strange",
  },
  stakes: {
    label: "What is at stake",
    how: "what is lost if it goes wrong",
  },
  close_to_you: {
    label: "Close to you",
    how: "an object, a gesture or a moment of the viewer's own day",
  },
  voice: {
    label: "Someone's words",
    how: "words really said or written, taken from a fact",
  },
  order: {
    label: "An order",
    how: "tells the viewer to do or stop doing one thing, now",
  },
  result: {
    label: "The end first",
    how: "shows the ending, so the viewer wants to know how it came to that",
  },
  gap: {
    label: "The missing piece",
    how: "names exactly what is unknown or missing, without teasing",
  },
};

export const ENDINGS = [
  "offer",
  "vote",
  "your_story",
  "dare",
  "callback",
  "next",
] as const;
export type Ending = (typeof ENDINGS)[number];

export const ENDING_STYLES: Record<Ending, { label: string; how: string }> = {
  offer: {
    label: "An offer",
    how: "the viewer comments the keyword and is sent something. Only when the owner's comment names what is sent, and never promise anything else",
  },
  vote: {
    label: "A vote",
    how: "a side to take, or what the viewer would have believed or done, so easy that one word answers it",
  },
  your_story: {
    label: "Their story",
    how: "a question about the viewer's own experience of it, that only they can answer",
  },
  dare: {
    label: "A dare",
    how: "one small thing to try, or to look at with new eyes",
  },
  callback: {
    label: "Back to the start",
    how: "returns to the hook's words or image, which now mean something else, and asks for nothing",
  },
  next: {
    label: "What comes next",
    how: "wonders aloud about a subject this story opened, and whether the viewer wants it. Say it as a wish, never as a video that already exists",
  },
};

/**
 * How long a channel rests from what its last videos used (FR-SC-4): the
 * story for three videos, the kind of hook for two, the ending for one, the
 * first words of a hook for as long as the memory goes.
 */
export const VARIETY = {
  shape: 3,
  hook: 2,
  ending: 1,
  /** The opening words of a hook that must differ. */
  openingWords: 3,
  /** How many videos the memory holds. */
  memory: 8,
  /** V12-28 (FR-SB-7): a look that the last videos had, and the scene they opened with. */
  look: 2,
  opening: 1,
  /** How many of the last video's scenes the next one may use again; real pictures do not count. */
  sharedScenes: 3,
} as const;
