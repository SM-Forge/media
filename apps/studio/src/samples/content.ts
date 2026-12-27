import type {
  ChannelInput,
  ResearchBrief,
  ScriptOutput,
  StoryboardOutput,
} from "@media/schema";
import { generateLook, MAX_DRAWINGS, NEW_INK } from "@media/schema";

// The sample workspace (PRD FR-UI-7): made up for the Studio, about commands
// anyone can check in the public documentation. No personal data.

type Palette = ChannelInput["brandKit"]["palette"];

function sampleChannel(
  c: Pick<
    ChannelInput,
    "slug" | "name" | "language" | "platforms" | "ctaKeyword" | "topicBrief"
  > & { palette: Palette; voice: string; caption: string },
): ChannelInput {
  const { palette, voice, caption, ...rest } = c;
  return {
    ...rest,
    brandKit: {
      palette,
      font: "Inter",
      mono: "JetBrains Mono",
      radius: 16,
      captionStyle: caption,
      logoAssetId: null,
    },
    styleMd: [
      "# STYLE.md (sample)",
      "",
      "## Rules",
      "- The first scene shows the problem, in 2 s at most.",
      "- A new scene every 3 to 5 s.",
      "- One command per video, typed on screen.",
      "",
      "## Never do",
      "- Show a command that deletes files without saying so.",
      "",
    ].join("\n"),
    voice: { source: "library", engine: "kokoro", voice },
    avatar: {
      seed: c.slug,
      look: generateLook(c.slug, { accent: palette.accent, fg: NEW_INK }),
      presence: "scenes",
    },
    agentOrder: ["claude-cli", "codex-cli"],
    defaultModes: {},
    topicSources: [{ type: "hacker_news" }],
    drawingsPerVideo: MAX_DRAWINGS,
  };
}

/** The name says it wherever a channel is named: lists, choices, the activity. */
export const SAMPLE_CHANNELS = {
  terminal: sampleChannel({
    slug: "sample-terminal-tips",
    name: "Sample: Terminal Tips",
    language: "en",
    platforms: ["instagram", "tiktok"],
    ctaKeyword: "SHELL",
    topicBrief: "Short, practical tips for people who live in a terminal.",
    voice: "af_heart",
    caption: "pop",
    palette: {
      bg: "#0d1117",
      grid: "#1a212b",
      fg: "#f0f6fc",
      muted: "#8b949e",
      card: "#161b22",
      accent: "#58d68d",
      accentSoft: "#1e5b3a",
      warn: "#f0883e",
    },
  }),
  code: sampleChannel({
    slug: "sample-petit-code",
    name: "Sample: Petit Code",
    language: "fr",
    platforms: ["youtube_shorts"],
    ctaKeyword: "GIT",
    topicBrief: "Git et le code, expliqués sans jargon.",
    voice: "ff_siwis",
    caption: "calm",
    palette: {
      bg: "#f7f3ea",
      grid: "#eae3d3",
      fg: "#1d1b18",
      muted: "#857d70",
      card: "#ffffff",
      accent: "#3f5efb",
      accentSoft: "#c9d1fd",
      warn: "#c2571a",
    },
  }),
};

const BASH = "https://www.gnu.org/software/bash/manual/bash.html";

const historyBrief: ResearchBrief = {
  topic: "Finding an old command with Ctrl+R",
  angle: "You typed that long command last week: the shell still has it",
  facts: [
    {
      claim:
        "In Bash, Ctrl+R searches backward through the history as you type.",
      source: `${BASH}#Commands-For-History`,
    },
    {
      claim: "Bash keeps the last 500 commands unless HISTSIZE says otherwise.",
      source: `${BASH}#Bash-Variables`,
    },
  ],
  avoid: ["That every shell keeps its history for ever."],
};

export const historyScript: ScriptOutput = {
  hooks: [
    {
      text: "Stop pressing the up arrow.",
      why: "Everyone does it, and it is slow: the viewer sees themselves.",
      kind: "order",
    },
    {
      text: "Your shell remembers everything.",
      why: "A surprise, but it does not say what the viewer gains.",
      kind: "contradiction",
    },
  ],
  chosenHook: 0,
  rationale:
    "The first hook names a habit. The rest shows one key that replaces it.",
  story: {
    shape: "how_to",
    why: "The viewer can try it before the video ends. A belief that breaks came closest: many think the command is lost.",
  },
  ending: "offer",
  sections: [
    { kind: "hook", text: "Stop pressing the up arrow." },
    {
      kind: "context",
      text: "That long command from last week is still in your shell. Bash keeps the last 500.",
    },
    {
      kind: "point",
      text: "Press Control R, then type any part of it. The newest match shows up as you type.",
    },
    {
      kind: "point",
      text: "Not the one you want? Press Control R again to go further back.",
    },
    {
      kind: "outcome",
      text: "Press Enter and it runs. No scrolling, no copy and paste.",
    },
    { kind: "cta", text: "Comment SHELL and I'll send you the full list." },
  ],
};

export const historyStoryboard = (channelId: string): StoryboardOutput => ({
  rationale:
    "The habit first, as big words; then a real terminal, because the tip is something you do with your hands.",
  plan: {
    schemaVersion: 1,
    channelId,
    language: "en",
    captions: { style: "pop" },
    scenes: [
      {
        id: "s1",
        scene: "kinetic-text@1",
        section: 0,
        durationMs: 2000,
        props: { words: "Stop pressing the up arrow", emphasis: "up arrow" },
      },
      {
        id: "s2",
        scene: "big-number@1",
        section: 1,
        durationMs: 4000,
        props: {
          value: "500",
          label: "commands kept by Bash",
          sourceNote: "Bash manual",
        },
      },
      {
        id: "s3",
        scene: "terminal@1",
        section: 2,
        durationMs: 6000,
        props: {
          folder: "my-app",
          branch: "main",
          lines: [
            { kind: "command", text: "tar -xzf backup.tgz" },
            { kind: "output", text: "backup/" },
            {
              kind: "output",
              text: "(reverse-i-search)`ta': tar -xzf backup.tgz",
            },
          ],
          caption: "Control R, then a few letters",
        },
      },
      {
        id: "s4",
        scene: "icon-callout@1",
        section: 3,
        durationMs: 4000,
        props: { icon: "search", text: "Control R again: further back" },
      },
      {
        id: "s5",
        scene: "title-card@1",
        section: 4,
        durationMs: 3500,
        props: { title: "Enter, and it runs", subtitle: "No scrolling" },
      },
      {
        id: "s6",
        scene: "cta-end@1",
        section: 5,
        durationMs: 3500,
        props: { keyword: "SHELL", line: "and get the full list" },
      },
    ],
  },
  sceneRequests: [],
});

const GIT = "https://git-scm.com/docs";
const undoBrief: ResearchBrief = {
  topic: "Undoing the last commit",
  angle: "A commit made too early is easy to take back while it is only yours",
  facts: [
    {
      claim:
        "git reset --soft HEAD~1 takes back the last commit and keeps its changes staged.",
      source: `${GIT}/git-reset`,
    },
    {
      claim: "git commit --amend replaces the last commit with a new one.",
      source: `${GIT}/git-commit`,
    },
  ],
  avoid: ["That it is safe on a commit others have already pulled."],
};
const undoScript: ScriptOutput = {
  hooks: [
    {
      text: "Committed too early? Take it back.",
      why: "A small fear every developer knows, and the way out.",
      kind: "stakes",
    },
    {
      text: "One line undoes your last commit.",
      why: "Clear, but it starts with the answer.",
      kind: "result",
    },
  ],
  chosenHook: 0,
  rationale: "Fear, then relief: the command comes only after the problem.",
  story: {
    shape: "rescue",
    why: "Something went wrong and can still be saved. How to do it came closest, but the fear is what holds the viewer.",
  },
  ending: "your_story",
  sections: [
    { kind: "hook", text: "Committed too early? Take it back." },
    {
      kind: "event",
      text: "You forgot a file, or the message is wrong. Nobody has pulled it yet.",
    },
    {
      kind: "point",
      text: "Type git reset, dash dash soft, HEAD tilde one. The commit is gone, your changes stay.",
    },
    {
      kind: "turn",
      text: "Only the message is wrong? git commit, dash dash amend.",
    },
    { kind: "outcome", text: "Fix it, commit again, and nobody ever knows." },
    {
      kind: "cta",
      text: "What's the last commit you wished you could take back?",
    },
  ],
};

const aliasBrief: ResearchBrief = {
  topic: "Un alias Git pour les commandes de tous les jours",
  angle: "Deux lettres à la place d'une commande entière",
  facts: [
    {
      claim:
        "git config --global alias.st status permet d'écrire git st à la place de git status.",
      source: "https://git-scm.com/book/en/v2/Git-Basics-Git-Aliases",
    },
    {
      claim: "Les alias sont enregistrés dans le fichier de configuration Git.",
      source: `${GIT}/git-config`,
    },
  ],
  avoid: ["Qu'un alias change la commande elle-même."],
};

/** One sample video, up to the step it is at. Its last step waits for the owner, unless it is finished. */
export interface SampleVideo {
  channel: keyof typeof SAMPLE_CHANNELS;
  title: string;
  topic: string;
  brief: ResearchBrief;
  script?: ScriptOutput;
  storyboard?: (channelId: string) => StoryboardOutput;
  finished?: boolean;
}

export const SAMPLE_VIDEOS: readonly SampleVideo[] = [
  {
    channel: "terminal",
    title: "Ctrl+R finds any command you typed",
    topic: "Searching the shell history with Ctrl+R",
    brief: historyBrief,
    script: historyScript,
    storyboard: historyStoryboard,
    finished: true,
  },
  {
    channel: "code",
    title: "Un alias Git en une ligne",
    topic: "Les alias Git",
    brief: aliasBrief,
  },
  {
    channel: "terminal",
    title: "Undo your last commit",
    topic: "Taking back a commit that was made too early",
    brief: undoBrief,
    script: undoScript,
  },
  {
    channel: "terminal",
    title: "The key that replaces the up arrow",
    topic: "Ctrl+R, shown in a real terminal",
    brief: historyBrief,
    script: historyScript,
    storyboard: historyStoryboard,
  },
];

export const SAMPLE_POSTS = {
  instagram: {
    caption:
      "That long command from last week is still in your shell. Control R, a few letters, Enter. Comment SHELL for the full list.",
  },
  tiktok: { caption: "Stop pressing the up arrow. Comment SHELL for the list" },
  youtube_shorts: null,
};
export const SAMPLE_HASHTAGS = ["#terminal", "#bash", "#devtips"];

export const SAMPLE_TOPICS = [
  {
    title: "Jump between two folders with cd -",
    url: `${BASH}#Bourne-Shell-Builtins`,
    score: 88,
    why: "Everyone who works in two folders types the long path again and again.",
    angle: "Show the long way, then the dash.",
  },
  {
    title: "Fix a typo in the last command with ^old^new",
    url: `${BASH}#Event-Designators`,
    score: 74,
    why: "A small gesture that saves retyping a whole line.",
    angle: "One wrong letter, one correction, no arrow keys.",
  },
];
