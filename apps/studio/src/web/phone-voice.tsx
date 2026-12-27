import { timecode } from "@media/schema";
import { useEffect, useRef } from "react";
import { Icon } from "./icons.js";
import { Scrub, segmentAt, usePlayerKeys, type Segment } from "./player.js";
import { RATES, usePlayback, type Playback } from "./playback.js";

// The voice step on a phone (PRD FR-UI-12): its player stays at the top while
// the words scroll, and a tap on a word plays from there.

export function PhoneVoice({
  playback,
  words,
}: {
  playback: Playback;
  words: readonly Segment[];
}) {
  const playing = usePlayback(playback, (s) => s.playing);
  const rate = usePlayback(playback, (s) => s.rate);
  const ms = usePlayback(playback, (s) => s.ms);
  const duration = usePlayback(playback, (s) => s.durationMs);
  usePlayerKeys(playback, {});
  const next = RATES.find((r) => r > rate) ?? RATES[0];
  return (
    <>
      <div className="phone-take">
        <Scrub playback={playback} segments={words} className="take" />
        <div>
          <button
            type="button"
            className="btn ghost icon-only"
            aria-label="5 seconds back"
            onClick={() => playback.nudge(-5_000)}
          >
            <Icon name="rewind" size={20} />
          </button>
          <button
            type="button"
            className="play"
            aria-label={playing ? "Pause" : "Play"}
            onClick={playback.toggle}
          >
            <Icon name={playing ? "pause" : "play"} size={24} />
          </button>
          <button
            type="button"
            className="btn ghost"
            aria-label={`Speed: ${rate}×`}
            onClick={() => playback.setRate(next)}
          >
            {rate}×
          </button>
          <span className="mono">
            {timecode(ms)} <span className="muted">/ {timecode(duration)}</span>
          </span>
        </div>
      </div>
      <h3>
        Words <span className="muted">tap one to hear it from there</span>
      </h3>
      <TapWords playback={playback} words={words} />
    </>
  );
}

/**
 * Running text, not a button per word: the time line above does the same for
 * a keyboard and a screen reader.
 */
function TapWords({
  playback,
  words,
}: {
  playback: Playback;
  words: readonly Segment[];
}) {
  const text = useRef<HTMLParagraphElement>(null);
  const at = usePlayback(playback, (s) =>
    s.ms > 0 ? segmentAt(words, s.ms) : -1,
  );
  // The text follows the voice, once the word is about to leave the screen.
  useEffect(() => {
    const word = text.current?.children[at];
    const box = text.current?.closest(".stage-body");
    if (!playback.state.playing || !word || !box) return;
    const bottom = box.getBoundingClientRect().bottom;
    if (word.getBoundingClientRect().bottom > bottom - 50)
      box.scrollBy?.({ top: box.clientHeight / 2.4, behavior: "smooth" });
  }, [at, playback]);
  const className = (i: number) => {
    if (i === at) return "now";
    return i < at ? "said" : undefined;
  };
  return (
    <p
      ref={text}
      className="tap-words"
      onClick={(e) => {
        const word = (e.target as HTMLElement).dataset.word;
        if (word) playback.playFrom(words[Number(word)]!.startMs, e);
      }}
    >
      {words.map((w, i) => (
        <span key={i} data-word={i} className={className(i)}>
          {w.label}{" "}
        </span>
      ))}
    </p>
  );
}
