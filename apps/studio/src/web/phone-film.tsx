import { timecode } from "@media/schema";
import { useState, type ReactNode } from "react";
import { Icon, type IconName } from "./icons.js";
import { useKeys } from "./keys.js";
import { CommentDots, Scrub, usePlayerKeys, type Segment } from "./player.js";
import {
  chooseOverFilm,
  overFilmOptions,
  type OverFilm,
} from "./platform-ui.js";
import { RATES, usePlayback, type Playback } from "./playback.js";
import { Sheet } from "./sheet.js";
import { Segmented } from "./ui.js";

// The preview and the final on a phone (PRD FR-UI-12): the film as large as
// the screen allows, its time line under it, and the rest in sheets.

/** What goes beside the film: on a phone each kind is a sheet of its own. */
export type Panel = "comments" | "sounds" | "checks" | "scenes";
const PANELS: Record<Panel, [title: string, icon: IconName]> = {
  comments: ["Comments", "message"],
  sounds: ["Sounds", "music"],
  checks: ["Checks and the file", "check"],
  scenes: ["Scenes", "list"],
};

export interface Layer {
  on: boolean;
  toggle: () => void;
}

export function PhoneFilm({
  playback,
  segments,
  marks,
  over,
  captions,
  nativeFullscreen,
  screen,
  parts,
}: {
  playback: Playback;
  segments: readonly Segment[];
  /** Where the open comments are. */
  marks: readonly number[];
  over: OverFilm;
  captions?: Layer | undefined;
  /** A video file has the phone's own full screen; the preview is no file. */
  nativeFullscreen: boolean;
  screen: ReactNode;
  parts: readonly (readonly [Panel, ReactNode])[];
}) {
  const [full, setFull] = useState(false);
  const jumps = usePlayback(playback, (s) => s.jumps);
  // What jumps to a moment shows it: the panel is open until the next jump.
  const [asked, setAsked] = useState<{
    panel: Panel | "player";
    jumps: number;
  } | null>(null);
  const open = asked?.jumps === jumps ? asked.panel : null;
  const playing = usePlayback(playback, (s) => s.playing);
  const fill = () => {
    if (!nativeFullscreen) return setFull(true);
    try {
      playback.fullscreen();
    } catch {
      // The phone has none, or the file is not ready: over the page instead.
      setFull(true);
    }
  };
  const show = (panel: Panel | "player") => {
    // A comment goes where the film is now.
    if (panel === "comments" && playback.state.playing) playback.toggle();
    setAsked({ panel, jumps });
  };
  const close = () => setAsked(null);
  usePlayerKeys(playback, { captions, fullscreen: fill });
  useKeys({
    c: () => show("comments"),
    escape: full ? () => setFull(false) : undefined,
  });
  const sign = playing ? "Pause" : "Play";
  return (
    <div className={full ? "phone-film full" : "phone-film"}>
      <div className="film-row">
        <div className="screen">
          {screen}
          <button
            type="button"
            className={playing ? "film-tap on" : "film-tap"}
            aria-label={`${sign} the film`}
            onClick={playback.toggle}
          >
            <Icon name="play" size={34} />
          </button>
        </div>
        {!full && (
          <div className="film-rail">
            <Side icon="maximize" label="Full screen" onClick={fill} />
            {(Object.keys(PANELS) as Panel[])
              .filter((p) => parts.some(([panel]) => panel === p))
              .map((p) => (
                <Side
                  key={p}
                  icon={PANELS[p][1]}
                  label={PANELS[p][0]}
                  count={p === "comments" ? marks.length : 0}
                  onClick={() => show(p)}
                />
              ))}
            <Side
              icon="sliders"
              label="Player"
              onClick={() => show("player")}
            />
          </div>
        )}
      </div>
      <div className="film-line">
        <button
          type="button"
          className="play"
          aria-label={sign}
          onClick={playback.toggle}
        >
          <Icon name={playing ? "pause" : "play"} size={20} />
        </button>
        <div className="timeline">
          <Scrub playback={playback} segments={segments} />
          <CommentDots at={marks} playback={playback} />
        </div>
        <Time playback={playback} />
      </div>
      {full && (
        <button
          type="button"
          className="btn icon-only film-close"
          aria-label="Close full screen"
          onClick={() => setFull(false)}
        >
          <Icon name="x" size={20} />
        </button>
      )}
      {open === "player" && (
        <Sheet title="Player" onClose={close}>
          <PlayerSettings playback={playback} over={over} captions={captions} />
        </Sheet>
      )}
      {open && open !== "player" && (
        <Sheet
          title={PANELS[open][0]}
          // There one types.
          light={open !== "comments"}
          onClose={close}
        >
          <div className="film-panel">
            {parts.map(
              ([panel, part], i) => panel === open && <div key={i}>{part}</div>,
            )}
          </div>
        </Sheet>
      )}
    </div>
  );
}

function Side({
  icon,
  label,
  count = 0,
  onClick,
}: {
  icon: IconName;
  label: string;
  count?: number;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className="btn ghost icon-only"
      aria-label={count > 0 ? `${label}, ${count} open` : label}
      onClick={onClick}
    >
      <Icon name={icon} size={20} />
      {count > 0 && <span className="count">{count}</span>}
    </button>
  );
}

function Time({ playback }: { playback: Playback }) {
  const ms = usePlayback(playback, (s) => s.ms);
  return <span className="mono">{timecode(ms)}</span>;
}

function PlayerSettings({
  playback,
  over,
  captions,
}: {
  playback: Playback;
  over: OverFilm;
  captions: Layer | undefined;
}) {
  const rate = usePlayback(playback, (s) => s.rate);
  const loops = usePlayback(playback, (s) => s.loop !== null);
  return (
    <>
      <div className="field">
        <span>Speed</span>
        <Segmented
          label="Speed"
          value={String(rate)}
          options={RATES.map((r) => [String(r), `${r}×`] as const)}
          onChange={(r) => playback.setRate(Number(r))}
        />
      </div>
      {over.platforms.length > 0 && (
        <div className="field">
          <span>Platform buttons</span>
          <Segmented
            label="Platform buttons"
            value={over.shown ?? "off"}
            options={overFilmOptions(over)}
            onChange={(option) => chooseOverFilm(over, option)}
          />
          <small>What the app covers; the dark sides are cut off</small>
        </div>
      )}
      <ul className="phone-switches">
        {captions && (
          <Switch
            {...captions}
            label="Captions"
            note="The words on the screen"
          />
        )}
        {over.platforms.length === 0 && (
          <Switch
            on={over.shown !== null}
            toggle={() => over.show(over.shown ? null : "plain")}
            label="Safe zones"
            note="What stays clear of the platforms' buttons"
          />
        )}
        <Switch
          on={loops}
          toggle={playback.toggleLoopAll}
          label="Loop"
          note="At its end it starts again"
        />
      </ul>
    </>
  );
}

function Switch({
  on,
  toggle,
  label,
  note,
}: Layer & { label: string; note: string }) {
  return (
    <li>
      <span>
        <b>{label}</b>
        <small>{note}</small>
      </span>
      <button
        type="button"
        className="switch"
        role="switch"
        aria-checked={on}
        aria-label={label}
        onClick={toggle}
      />
    </li>
  );
}
