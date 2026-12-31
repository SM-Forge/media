import {
  ENDING_STYLES,
  HOOKS,
  numbersIn,
  repeatIssues,
  type ResearchBrief,
  sourceDoubt,
  sceneName,
  sceneText,
  SECTION_LABELS,
  type SourceCheck,
  SCRIPT_LIMITS,
  ScriptInput,
  scriptIssues,
  type ScriptOutput,
  type Sum,
  StoryboardInput,
  type StoryboardOutput,
  STORIES,
  type TopicOutput,
  VOICE_TARGETS,
  VoiceInput,
  type VoiceOutput,
  timecode,
  wordCount,
  WORDS_PER_SECOND,
} from "@media/schema";
import { useState, type ReactNode } from "react";
import { useAssetUrl } from "./assets.js";
import { Problems } from "./channel-form.js";
import { Icon } from "./icons.js";
import { usePhone } from "./phone.js";
import { PhoneScenes } from "./phone-storyboard.js";
import { PhoneVoice } from "./phone-voice.js";
import { useMedia, type Playback } from "./playback.js";
import { useVoiceName } from "./video-voice.js";
import { LeftOut, VisualGrid } from "./visuals.js";
import { Scrub, Transport, Words, type Segment } from "./player.js";

// What each step made, for reading at its gate (PRD FR-PL-3).

/** Names and values, in two columns. */
export function Facts({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="facts">
      {rows.map(([name, value]) => (
        <div key={name}>
          <dt>{name}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function Check({ ok, children }: { ok: boolean; children: ReactNode }) {
  return (
    <li className={ok ? "check" : "check check-off"}>
      <Icon name={ok ? "check" : "alert"} size={12} />
      {!ok && <span className="sr-only">To fix: </span>}
      {children}
    </li>
  );
}

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

/* ── Topic ── */

export function TopicView({ output }: { output: TopicOutput }) {
  const { topic } = output;
  const [type, value] =
    topic.type === "url"
      ? ["A web page", topic.url]
      : topic.type === "app"
        ? ["An app of yours, read only", topic.repo]
        : ["Your own words", topic.text];
  return (
    <div className="reading">
      <h2 className="lead">{output.title}</h2>
      <Facts
        rows={[
          ["Starts from", type],
          [
            topic.type === "text" ? "Topic" : "Address",
            /^https?:/.test(value) ? (
              <a href={value} target="_blank" rel="noreferrer">
                {value}
              </a>
            ) : (
              value
            ),
          ],
        ]}
      />
      <p className="muted">
        The topic has no gate: you approved it when you created the video.
      </p>
    </div>
  );
}

/* ── Research ── */

/** A claim with its numbers marked: they are what the video must get right. */
function Claim({ text }: { text: string }) {
  if (numbersIn(text).length === 0) return <>{text}</>;
  return text
    .split(/(\d(?:[\d.,]*\d)?)/)
    .map((part, i) => (i % 2 ? <mark key={i}>{part}</mark> : part));
}

function Source({ source }: { source: string }) {
  if (source.startsWith("repo:"))
    return <span className="source mono">{source.slice("repo:".length)}</span>;
  const url = new URL(source);
  return (
    <a className="source" href={source} target="_blank" rel="noreferrer">
      <Icon name="link" size={12} />
      {url.hostname.replace(/^www\./, "")}
      {url.pathname === "/" ? "" : url.pathname}
    </a>
  );
}

function Bullets({ title, items }: { title: string; items: string[] }) {
  if (items.length === 0) return null;
  return (
    <>
      <h3>{title}</h3>
      <ul>
        {items.map((item, i) => (
          <li key={i}>{item}</li>
        ))}
      </ul>
    </>
  );
}

const VERDICTS: Record<SourceCheck["verdict"], string> = {
  agree: "The sources agree",
  one_source: "Only one source says it",
  contradict: "The sources contradict each other",
  unclear: "It is not clear whether the sources agree",
};

/** V14-7: what each source says about the point the video turns on. From web pages: shown as text only. */
function Sources({ check }: { check: SourceCheck }) {
  return (
    <>
      <h3>
        The main point <span className="muted">{VERDICTS[check.verdict]}</span>
      </h3>
      <p>
        <Claim text={check.point} />
      </p>
      <ol className="fact-list" aria-label="What each source says">
        {check.sides.map((side, i) => (
          <li key={i}>
            <p>
              <Claim text={side.says} />
            </p>
            <Source source={side.source} />
          </li>
        ))}
      </ol>
    </>
  );
}

export function ResearchView({ brief }: { brief: ResearchBrief }) {
  return (
    <div className="reading">
      {brief.sources && <Sources check={brief.sources} />}
      {brief.sources?.verdict === "agree" && sourceDoubt(brief) && (
        <p className="muted">
          It says they agree, but it does not name two different pages of its
          own facts for it. Look at them before you approve it.
        </p>
      )}
      {brief.sources === null && (
        <p className="muted">
          The research could not say whether its sources agree on the main
          point. Look at them before you approve it.
        </p>
      )}
      <h3>Angle</h3>
      <p className="lead">{brief.angle}</p>
      <h3>
        Facts{" "}
        <span className="muted">
          {brief.facts.length}, each with its source
        </span>
      </h3>
      <ol className="fact-list">
        {brief.facts.map((f, i) => (
          <li key={i}>
            <p>
              <Claim text={f.claim} />
            </p>
            <Source source={f.source} />
          </li>
        ))}
      </ol>
      {brief.visuals && (
        <>
          <h3>
            What we can show{" "}
            <span className="muted">
              {brief.visuals.length}, each with its source and licence
            </span>
          </h3>
          <VisualGrid visuals={brief.visuals} />
          <LeftOut items={brief.leftOut ?? []} />
        </>
      )}
      <Bullets title="Do not say" items={brief.avoid} />
      {brief.app && (
        <>
          <h3>Who the app is for</h3>
          <p>{brief.app.targetUser}</p>
          <Bullets title="What it does" items={brief.app.features} />
          <Bullets title="What people gain" items={brief.app.benefits} />
          <Bullets title="Screens to show" items={brief.app.keyScreens} />
        </>
      )}
    </div>
  );
}

/* ── Script ── */

/** FR-SC-1: the script opening with another of its hooks. */
export function withHook(script: ScriptOutput, hook: number): ScriptOutput {
  return {
    ...script,
    chosenHook: hook,
    sections: script.sections.map((s, i) =>
      i === 0 && s.kind === "hook"
        ? { ...s, text: script.hooks[hook]!.text }
        : s,
    ),
  };
}

const within = (n: number, [min, max]: readonly [number, number]) =>
  n >= min && n <= max;

/** FR-SC-4: what a script repeats of the channel's last videos, or that it repeats nothing. */
export function RepeatChecks({
  script,
  input,
}: {
  script: ScriptOutput;
  input: unknown;
}) {
  const recent = ScriptInput.safeParse(input).data?.recent ?? [];
  if (!script.story || recent.length === 0) return null;
  const repeats = repeatIssues(script, recent);
  return (
    <ul className="checks" aria-label="Next to the last videos">
      {repeats.length === 0 && (
        <Check ok>Unlike the channel&apos;s last videos</Check>
      )}
      {repeats.map((i, n) => (
        <Check key={n} ok={false}>
          {i.message}
        </Check>
      ))}
    </ul>
  );
}

/** What the script worked out itself (FR-SC-6), so that the owner can check it. */
function Sums({ sums }: { sums: readonly Sum[] }) {
  if (sums.length === 0) return null;
  return (
    <>
      <h3>Worked out from the facts</h3>
      <ul>
        {sums.map((s) => (
          <li key={s.number}>
            <b>{s.number}</b>: <span className="mono">{s.how}</span>
            {s.assumes && <small> ({s.assumes})</small>}
          </li>
        ))}
      </ul>
    </>
  );
}

/** The rules of FR-SC-2 as the script stands, also while it is edited. */
export function ScriptChecks({
  script,
  input,
}: {
  script: ScriptOutput;
  input: unknown;
}) {
  const total = script.sections.reduce((n, s) => n + wordCount(s.text), 0);
  const hook = wordCount(script.hooks[script.chosenHook]?.text ?? "");
  const cta = wordCount(script.sections.at(-1)?.text ?? "");
  const asked = ScriptInput.safeParse(input).data;
  const issues = asked ? scriptIssues(script, asked) : [];
  const { totalWords, hookMaxWords, ctaWords } = SCRIPT_LIMITS;
  return (
    <ul className="checks" aria-label="Checks">
      {within(total, totalWords) && (
        <Check ok>
          {total} words, about {Math.round(total / WORDS_PER_SECOND)} s
        </Check>
      )}
      {hook <= hookMaxWords && <Check ok>Hook: {hook} words</Check>}
      {within(cta, ctaWords) && <Check ok>Call to action: {cta} words</Check>}
      {issues.map((i, n) => (
        <Check key={n} ok={false}>
          {i.message}
        </Check>
      ))}
    </ul>
  );
}

export function ScriptView({
  script,
  input,
  hook,
  onHook,
}: {
  script: ScriptOutput;
  input: unknown;
  hook: number;
  /** Left out when the script cannot change. */
  onHook?: ((hook: number) => void) | undefined;
}) {
  const shown = withHook(script, hook);
  const { story, ending } = script;
  let spoken = 0;
  return (
    <div className="reading">
      {story && (
        <>
          <h3>The story: {STORIES[story.shape].label.toLowerCase()}</h3>
          <p>{story.why}</p>
          <RepeatChecks script={shown} input={input} />
        </>
      )}
      <fieldset className="hooks">
        <legend>
          {onHook ? "Choose the hook, the first words people hear" : "Hook"}
        </legend>
        {script.hooks.map((h, i) => (
          <label key={i} className={i === hook ? "hook on" : "hook"}>
            <input
              type="radio"
              name="hook"
              value={i}
              checked={i === hook}
              disabled={!onHook}
              onChange={() => onHook?.(i)}
            />
            <span>
              <b>{h.text}</b>
              <small>
                {h.kind && `${HOOKS[h.kind].label}. `}
                {h.why}
              </small>
            </span>
            {i === script.chosenHook && (
              <span className="chip">In this version</span>
            )}
          </label>
        ))}
      </fieldset>
      <h3>Script</h3>
      <ol className="sections">
        {shown.sections.map((s, i) => {
          const at = (spoken / WORDS_PER_SECOND) * 1000;
          spoken += wordCount(s.text);
          return (
            <li key={i}>
              <span className={`section-kind kind-${s.kind}`}>
                {SECTION_LABELS[s.kind]}
              </span>
              <p>
                {s.text}
                {s.kind === "cta" && ending && (
                  <small>{ENDING_STYLES[ending].label}</small>
                )}
                {s.moods && s.moods.length > 0 && (
                  <small title="How the voice says it, when it can act">
                    {s.moods.join(" · ")}
                    {s.pauses?.includes("rest") && " · then 2 s of silence"}
                  </small>
                )}
              </p>
              <span className="mono" title="About when it is said">
                {timecode(at)}
              </span>
            </li>
          );
        })}
      </ol>
      <Sums sums={script.sums ?? []} />
      <ScriptChecks script={shown} input={input} />
    </div>
  );
}

/* ── Storyboard ── */

/** One line of the timeline. A short part has room for its number only; its name comes under the lines. */
function Lane({
  label,
  one,
  segments,
  onLook,
}: {
  label: string;
  /** What one of them is called. */
  one: string;
  segments: readonly Segment[];
  onLook: (name: string) => void;
}) {
  return (
    <div className="lane">
      <span>{label}</span>
      <div>
        {segments.map((s, i) => {
          const name = `${one} ${i + 1}: ${s.label}, ${seconds(s.endMs - s.startMs)}`;
          const look = () => onLook(name);
          return (
            <button
              key={i}
              type="button"
              className="clip"
              aria-label={name}
              title={name}
              style={{
                flex: `${s.endMs - s.startMs} 1 0`,
                // Two digits, as long as all of them have a place.
                minWidth: `min(16px, ${100 / segments.length}%)`,
              }}
              onPointerEnter={look}
              onFocus={look}
              onClick={look}
            >
              <span>
                <b>{i + 1}</b> <span className="clip-name">{s.label}</span>
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

const RULER_MS = 5_000;
/** What the words of a mark need of the narrowest ruler: the last mark may have less. */
const MARK_ROOM = 0.08;

export function StoryboardView({
  output,
  input,
}: {
  output: StoryboardOutput;
  input: unknown;
}) {
  const phone = usePhone();
  /** The part of the timeline the owner points at. */
  const [looked, setLooked] = useState<string | null>(null);
  const { plan, sceneRequests } = output;
  const script = StoryboardInput.safeParse(input).data?.script;
  const section = (i: number) => {
    const kind = script?.sections[i]?.kind;
    return kind ? SECTION_LABELS[kind] : `Section ${i + 1}`;
  };
  const scenes: Segment[] = [];
  const sections: (Segment & { section: number })[] = [];
  let at = 0;
  for (const s of plan.scenes) {
    const endMs = at + s.durationMs;
    scenes.push({ startMs: at, endMs, label: sceneName(s.scene) });
    const last = sections.at(-1);
    if (last?.section === s.section) last.endMs = endMs;
    else
      sections.push({
        startMs: at,
        endMs,
        label: section(s.section),
        section: s.section,
      });
    at = endMs;
  }
  const requests = sceneRequests.length > 0 && (
    <>
      <h3>Scene requests</h3>
      <p className="muted">
        No library scene fitted these moments; the closest one is used. Each
        request can become a scene task (FR-SB-2).
      </p>
      <ul>
        {sceneRequests.map((r, i) => (
          <li key={i}>
            {section(r.section)}: {r.description}{" "}
            <span className="muted">Closest: {sceneName(r.closestScene)}</span>
          </li>
        ))}
      </ul>
    </>
  );
  if (phone)
    return (
      <div className="reading">
        <PhoneScenes
          plan={plan}
          input={input}
          cards={plan.scenes.map((s, i) => ({
            startMs: scenes[i]!.startMs,
            label: scenes[i]!.label,
            text: sceneText(s.props),
            section: section(s.section),
          }))}
        />
        {requests}
      </div>
    );
  return (
    <div className="reading wide">
      <h3>
        Timeline{" "}
        <span className="muted">
          about {seconds(at)}; the voice sets the exact times
        </span>
      </h3>
      <div className="lanes">
        <div className="lane ruler" aria-hidden="true">
          <span />
          <div>
            {Array.from(
              { length: Math.ceil((at * (1 - MARK_ROOM)) / RULER_MS) },
              (_, i) => (
                <span
                  key={i}
                  style={{ left: `${((i * RULER_MS) / at) * 100}%` }}
                >
                  {(i * RULER_MS) / 1000} s
                </span>
              ),
            )}
          </div>
        </div>
        <Lane
          label="Script"
          one="Part"
          segments={sections}
          onLook={setLooked}
        />
        <Lane label="Scenes" one="Scene" segments={scenes} onLook={setLooked} />
      </div>
      {/* A screen reader has each name already, on its part. */}
      <p className="muted lanes-name" aria-hidden="true">
        {looked ?? "Point at a part, or tap it, to read its name here."}
      </p>
      <h3>
        Scenes <span className="muted">{plan.scenes.length}</span>
      </h3>
      <table className="scene-table">
        <thead>
          <tr>
            <th scope="col">Starts</th>
            <th scope="col">Scene</th>
            <th scope="col">Said during it</th>
            <th scope="col">On screen</th>
            <th scope="col">Length</th>
          </tr>
        </thead>
        <tbody>
          {plan.scenes.map((s, i) => (
            <tr key={s.id}>
              <td className="mono">{timecode(scenes[i]!.startMs)}</td>
              <td>
                <span className="mono muted">{i + 1}</span> {scenes[i]!.label}
                {s.presenter && (
                  <small>
                    {" "}
                    presenter {s.presenter.pose}, {s.presenter.expression}
                  </small>
                )}
              </td>
              <td title={script?.sections[s.section]?.text}>
                {section(s.section)}
              </td>
              <td>{sceneText(s.props)}</td>
              <td className="mono">{seconds(s.durationMs)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {requests}
    </div>
  );
}

/* ── Voice ── */

/** The take: listen, follow its words (FR-VO-5), read its measurements (FR-VO-2). */
export function VoiceView({
  take,
  input,
  playback,
}: {
  take: VoiceOutput;
  input: unknown;
  playback: Playback;
}) {
  const url = useAssetUrl(take.audioAssetId);
  const media = useMedia(playback, take.durationMs);
  const asked = VoiceInput.safeParse(input).data;
  const nameOf = useVoiceName();
  const phone = usePhone();
  const words = take.words.map((w) => ({
    startMs: w.startMs,
    endMs: w.endMs,
    label: w.text,
  }));
  const { integratedLufs, lufsTolerance, maxGapMs } = VOICE_TARGETS;
  return (
    <div className="reading wide">
      {url.data && (
        <audio
          ref={media}
          preload="metadata"
          src={url.data}
          aria-label="Voice take"
          onError={url.renew}
        />
      )}
      <Problems error={url.error} />
      {phone ? (
        <PhoneVoice playback={playback} words={words} />
      ) : (
        <>
          <Scrub playback={playback} segments={words} className="take" />
          <Transport playback={playback} />
          <h3>
            Words <span className="muted">click one to hear it</span>
          </h3>
          <Words playback={playback} words={words} />
        </>
      )}
      <h3>Measurements</h3>
      <Facts
        rows={[
          ...(asked
            ? [
                ["Voice", nameOf(asked.voice, asked.language)] as [
                  string,
                  ReactNode,
                ],
              ]
            : []),
          ["Length", seconds(take.durationMs)],
          [
            "Loudness",
            `${take.integratedLufs} LUFS (target ${integratedLufs} ±${lufsTolerance})`,
          ],
          [
            "Longest silence",
            take.askedGapMs && take.longestGapMs > maxGapMs
              ? `${take.longestGapMs} ms (the script asked for it)`
              : `${take.longestGapMs} ms (at most ${maxGapMs})`,
          ],
          ...(take.wordsPerMinute
            ? [
                [
                  "Pace",
                  `${take.wordsPerMinute} words per minute${asked?.pace ? ` (asked: ${asked.pace.minWpm}–${asked.pace.maxWpm})` : ""}`,
                ] as [string, ReactNode],
              ]
            : []),
        ]}
      />
    </div>
  );
}
