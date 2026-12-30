import { useHostWords } from "./host.js";
import {
  STEP_KINDS,
  STEP_LABELS,
  type StepKind,
  type HostWords,
} from "@media/schema";
import { Problems } from "./channel-form.js";
import { Icon } from "./icons.js";
import { ShortcutList } from "./keys.js";
import { STEP_ICONS } from "./labels.js";
import {
  Checklist,
  hideChecklist,
  useChecklistHidden,
  useSample,
} from "./onboarding.js";
import { useSetup } from "./sample.js";
import { useShell } from "./shell.js";
import { QueryState } from "./status.js";
import { PageHead } from "./ui.js";

// PRD FR-UI-7: what each step does, the words the Studio uses, the shortcuts,
// and the welcome, the tour and the sample workspace again.

const STEPS: Record<StepKind, { makes: string; you: string }> = {
  topic: {
    makes:
      "What the video is about: a sentence you type, a page, an app, or a topic the daily scan found.",
    you: "You give it, so it never waits.",
  },
  research: {
    makes:
      "The agent looks the topic up and notes the facts, each with its source, and what not to say.",
    you: "Check that the facts are true and the angle is yours.",
  },
  script: {
    makes:
      "The words of the video: a hook, the points and the call to action, with a few hooks to choose from.",
    you: "Pick the hook. Read it aloud: is it how you speak?",
  },
  storyboard: {
    makes:
      "The scenes shown while the words are said: which motion graphic, what is on it and for how long.",
    you: "Check that each scene shows what is said at that moment.",
  },
  voice: {
    makes:
      "The channel's voice says the script. The time of each word sets the captions and the scenes.",
    you: "Listen for a wrong word or a strange pause.",
  },
  preview: {
    makes:
      "The whole video with its sound effects, played in the browser. Nothing is rendered yet, so a change costs little.",
    you: "Watch it all. Swap, silence or ban a sound beside it, leave comments on a moment, then approve it or send it back.",
  },
  thumbnail: {
    makes:
      "Three images to choose from: what people see before they press play.",
    you: "Choose one, change its words, or ask for others.",
  },
  final: {
    makes: "The finished MP4, rendered, with its loudness checked.",
    you: "Watch it once more: this is the file people will see.",
  },
  publish_pack: {
    makes: "The cover, and a text to paste for each platform, with hashtags.",
    you: "Approve it, then plan the post in the calendar. The Studio posts it where an account is connected; else you do.",
  },
};

const wordsOf = (host: HostWords): [string, string][] => [
  [
    "Gate",
    "Where a step stops and waits for you: approve it, change it, have it made again with a comment, or reject the video.",
  ],
  [
    "Side by side",
    "The storyboard and the voice are made at the same time, once the script is approved. Check them in any order: the preview starts when both are approved.",
  ],
  [
    "Manual and auto",
    "A step in manual stops at its gate. In auto it passes on its own. Each channel has its defaults, and each video can differ.",
  ],
  [
    "Autopilot",
    "A channel that finds its topics, makes its videos and posts them, as far as you let it: ask me, show me first, or full auto. Each channel starts switched off, and you see its coming week before you switch it on. What you start by hand keeps its own steps in manual or auto.",
  ],
  [
    "Stop everything",
    "One button for all channels, at the foot of the menu and at the top on a phone. At once nothing is searched, made or posted. Finished steps and planned hours are kept, and you say when it goes on.",
  ],
  [
    "Guardrails",
    "What holds for every channel on Autopilot, in every mode: a most a day, your share of the AI, one Stop, and a yes from you for a sensitive topic. A broken film is never posted.",
  ],
  [
    "Make tonight",
    `A new video can start at an hour you choose. It is then made without stops, and only the finished video waits for you.${host.plugIn && ` ${host.plugIn}`} Until its hour you can start it now, change the hour or discard it, on its page and in the lists.`,
  ],
  [
    "Made last night",
    "In the morning the Inbox opens with these videos: play the finished ones and approve them, and read why one did not work. The card goes away once you looked at everything in it.",
  ],
  [
    "Worker",
    `The program on ${host.yours} that does the work: it runs the agents, the voice and the rendering. While it is off, jobs wait.`,
  ],
  [
    "Agent",
    "Claude or Codex, which write the research, the script and the storyboard. If one reaches its limit, the other goes on.",
  ],
  [
    "Stale",
    "An earlier step changed. This one is made again on its own if it uses what changed; if not, it is kept.",
  ],
  [
    "The usual",
    "In the statistics: the video in the middle, when you line up all videos of a channel by their views at the same age. Each platform has its own, as each counts views in its own way.",
  ],
  [
    "STYLE.md",
    "The rules a channel's videos follow, in plain words. It can be drafted from videos you like.",
  ],
];

export function HelpPage() {
  const words = useHostWords();
  const shell = useShell();
  const setup = useSetup();
  const hidden = useChecklistHidden();
  const { add, remove, removing } = useSample();
  return (
    <section className="help">
      <PageHead
        title="Help"
        actions={
          <>
            <button type="button" className="btn" onClick={shell.welcome}>
              Show the welcome
            </button>
            <button type="button" className="btn primary" onClick={shell.tour}>
              Take the tour
            </button>
          </>
        }
      >
        How a video is made here, what the words mean, and the shortcuts.
      </PageHead>

      <section className="card" aria-labelledby="help-steps">
        <div className="card-head">
          <h2 id="help-steps">How a video is made</h2>
        </div>
        <ol className="help-steps">
          {STEP_KINDS.map((kind) => (
            <li key={kind}>
              <Icon name={STEP_ICONS[kind]} />
              <div>
                <h3>{STEP_LABELS[kind]}</h3>
                <p>{STEPS[kind].makes}</p>
                <p className="muted">{STEPS[kind].you}</p>
              </div>
            </li>
          ))}
        </ol>
      </section>

      <div className="help-cols">
        <section className="card" aria-labelledby="help-setup">
          <div className="card-head">
            <h2 id="help-setup">Your setup</h2>
            {hidden && (
              <div className="actions">
                <button
                  type="button"
                  className="btn sm"
                  onClick={() => hideChecklist(false)}
                >
                  Show it in the menu
                </button>
              </div>
            )}
          </div>
          <QueryState
            pending={setup.isPending}
            error={setup.error}
            retry={setup.refetch}
          />
          {setup.data && <Checklist setup={setup.data} />}
        </section>
        <section className="card" aria-labelledby="help-sample">
          <div className="card-head">
            <h2 id="help-sample">The sample workspace</h2>
          </div>
          <div className="card-body">
            <p>
              Two made-up channels with videos at different steps, topics and
              planned posts, to look around. Nothing runs in it, so it never
              uses your agents, and it never touches your own work.
            </p>
            <Problems error={add.error} />
            {setup.data && (
              <div className="actions">
                {setup.data.sample ? (
                  <button
                    type="button"
                    className="btn"
                    disabled={removing}
                    onClick={() => void remove()}
                  >
                    {removing ? "Removing…" : "Remove the sample"}
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn"
                    disabled={add.isPending}
                    onClick={() => add.mutate()}
                  >
                    {add.isPending ? "Adding…" : "Add the sample"}
                  </button>
                )}
              </div>
            )}
          </div>
        </section>
      </div>

      <section className="card" aria-labelledby="help-words">
        <div className="card-head">
          <h2 id="help-words">The words</h2>
        </div>
        <dl className="help-words">
          {wordsOf(words).map(([word, meaning]) => (
            <div key={word}>
              <dt>{word}</dt>
              <dd>{meaning}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section className="card" aria-labelledby="help-keys">
        <div className="card-head">
          <h2 id="help-keys">Keyboard shortcuts</h2>
        </div>
        <ShortcutList />
      </section>
    </section>
  );
}
