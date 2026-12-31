import {
  DEFAULT_VOICE_SETTINGS,
  speakingOf,
  VOICE_RANGES,
  type VoiceSettings,
} from "@media/schema";
import type { ReactNode } from "react";
import { Icon } from "./icons.js";
import { Slider } from "./ui.js";
import { configOf, SHOWN, type Draft } from "./voice-draft.js";

// The settings of the Voice Lab (PRD FR-VO-7), by how soon a change is heard.
// Only the ones the voice really has. On a tablet the sliders stand in the page
// and the words in a panel, so each part comes by itself.

type Sliding = keyof typeof SHOWN;

export function VoiceSliders({
  draft,
  change,
  canMake,
  onAnother,
}: {
  draft: Draft;
  change: (part: Partial<Draft>) => void;
  canMake: boolean;
  /** The same settings with another variation. */
  onAnother: () => void;
}) {
  const { settings } = draft;
  const set = (part: VoiceSettings) =>
    change({ settings: { ...settings, ...part } });
  const slider = (
    name: Exclude<Sliding, "speed">,
    label: string,
    step = 1,
    ends?: [string, string],
  ) => {
    const value = settings[name] ?? DEFAULT_VOICE_SETTINGS[name];
    return (
      <Slider
        name={name}
        label={label}
        {...VOICE_RANGES[name]}
        value={value}
        shown={SHOWN[name](value)}
        step={step}
        ends={ends}
        onChange={(next) => set({ [name]: next })}
      />
    );
  };
  const speaking = speakingOf(configOf(draft), draft.language);
  return (
    <>
      <Group title="Tone and speed" heard="heard at once">
        {slider("warmth", "Warmth", 1, ["Thin", "Full"])}
        {slider("clarity", "Clarity", 1, ["Soft", "Crisp"])}
        <Slider
          name="speed"
          {...VOICE_RANGES.speed}
          label="Speed"
          value={settings.speed ?? 1}
          shown={
            settings.speed ? SHOWN.speed(settings.speed) : "Channel's pace"
          }
          step={0.05}
          onChange={(speed) => set({ speed })}
        />
        {settings.speed === undefined ? (
          <p className="hint">
            It follows the pace of the channel&apos;s style. Move the slider to
            set your own.
          </p>
        ) : (
          <button
            type="button"
            className="text-button"
            onClick={() => set({ speed: undefined })}
          >
            Follow the channel&apos;s pace
          </button>
        )}
      </Group>
      {speaking !== "directed" && (
        <Group title="Clean-up" heard="next take">
          {slider("noiseReduction", "Noise reduction", 3)}
          {slider("pauseMs", "Pause between sentences", 10)}
        </Group>
      )}
      <Group title="Delivery" heard="next take">
        {speaking === "clone" ? (
          <>
            {slider("expressiveness", "Expressiveness", 5, [
              "Flat",
              "Dramatic",
            ])}
            {slider("stability", "Stability", 5, ["Varied", "Even"])}
            <button
              type="button"
              className="btn sm"
              disabled={!canMake}
              onClick={onAnother}
            >
              Another take, same settings
            </button>
          </>
        ) : speaking === "directed" ? (
          <>
            <button
              type="button"
              className="btn sm"
              disabled={!canMake}
              onClick={onAnother}
            >
              Another take, same settings
            </button>
            <p className="hint">
              In a video, the script gives each sentence its mood and the pause
              after it. Here, it speaks in its natural tone.
            </p>
          </>
        ) : (
          <p className="hint">
            {speaking === "library"
              ? "This AI voice has one tone. Aiden gives each line its own mood."
              : "With the native accent, the expression comes from the voice underneath. Choose “My own accent” to set it yourself."}
          </p>
        )}
      </Group>
    </>
  );
}

export type Word = NonNullable<VoiceSettings["words"]>[number];

export function Pronunciation({
  draft: { settings },
  change,
  typed,
  onTyped,
}: {
  draft: Draft;
  change: (part: Partial<Draft>) => void;
  /** Not added yet. The page keeps it: a panel that closes must not lose it. */
  typed: Word;
  onTyped: (typed: Word) => void;
}) {
  return (
    <>
      <Group title="Pronunciation" heard="next take">
        <Words
          words={settings.words ?? []}
          onChange={(words) => change({ settings: { ...settings, words } })}
          typed={typed}
          onTyped={onTyped}
        />
      </Group>
      <p className="hint details-note">
        Loudness is not a setting: every video plays at the same level.
      </p>
    </>
  );
}

function Group({
  title,
  heard,
  children,
}: {
  title: string;
  heard: string;
  children: ReactNode;
}) {
  return (
    <section>
      <h3>
        {title} <span className="heard">{heard}</span>
      </h3>
      {children}
    </section>
  );
}

function Words({
  words,
  onChange,
  typed,
  onTyped,
}: {
  words: Word[];
  onChange: (words: Word[]) => void;
  typed: Word;
  onTyped: (typed: Word) => void;
}) {
  const others = (w: string) =>
    words.filter((x) => x.word.toLowerCase() !== w.toLowerCase());
  return (
    <>
      {words.length > 0 && (
        <ul className="say-list">
          {words.map((w) => (
            <li key={w.word}>
              <span className="mono">{w.word}</span>
              <span>{w.say}</span>
              <button
                type="button"
                className="btn ghost sm icon-only"
                aria-label={`Forget how to say ${w.word}`}
                onClick={() => onChange(others(w.word))}
              >
                <Icon name="x" size={12} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <form
        className="say-new"
        onSubmit={(e) => {
          e.preventDefault();
          const added = { word: typed.word.trim(), say: typed.say.trim() };
          if (!added.word || !added.say) return;
          onChange([...others(added.word), added]);
          onTyped({ word: "", say: "" });
        }}
      >
        <input
          className="input"
          name="word"
          aria-label="Word"
          placeholder="kubectl"
          maxLength={40}
          value={typed.word}
          onChange={(e) => onTyped({ ...typed, word: e.target.value })}
        />
        <input
          className="input"
          name="say"
          aria-label="Say it like"
          placeholder="cube control"
          maxLength={80}
          value={typed.say}
          onChange={(e) => onTyped({ ...typed, say: e.target.value })}
        />
        <button type="submit" className="btn sm">
          Add
        </button>
      </form>
      <p className="hint">
        Write it as it sounds. Captions keep the real spelling.
      </p>
    </>
  );
}
