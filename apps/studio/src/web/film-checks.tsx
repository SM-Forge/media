import {
  FILM_BREAKS,
  FilmCheck,
  timecode,
  type FilmBreak,
  type FilmChecks as Checks,
} from "@media/schema";
import type { Playback } from "./playback.js";
import { Facts } from "./step-views.js";

const NAMES: Record<FilmCheck, readonly [name: string, fine: string]> = {
  words: ["Words", "All heard as written"],
  picture: ["Picture", "Never still, empty or broken"],
  text: ["Text", "All of it can be read"],
  sound: ["Sound", "The voice stays clear and even"],
};
/** A moment is easier to judge with what comes before it. */
const BEFORE_MS = 1_000;

/** V14-7: why this film goes nowhere, and what to do. */
export function BrokenFilm({
  broken,
  playback,
}: {
  broken: readonly FilmBreak[];
  playback: Playback;
}) {
  return (
    <section className="sub" aria-label="This film is broken">
      <h3>This film is broken</h3>
      <p className="error">
        It cannot be approved or posted. Make the final again: it is then drawn
        from the start. If it comes out the same, make the storyboard again: the
        scenes themselves are then at fault.
      </p>
      <ul className="sounds">
        {broken.map(({ what, atMs }, i) => (
          <li key={i}>
            <button
              type="button"
              className="comment-time mono"
              aria-label={`Watch at ${timecode(atMs)}: ${FILM_BREAKS[what]}`}
              onClick={() => playback.playFrom(atMs - BEFORE_MS)}
            >
              {timecode(atMs)}
            </button>
            <p>{FILM_BREAKS[what]}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** FR-RD-4: what was found in the finished film. For a video of the owner's it informs, and stops nothing. */
export function FilmChecks({
  checks: { ran, findings },
  playback,
}: {
  checks: Checks;
  playback: Playback;
}) {
  return (
    <section className="sub">
      <h3>
        Checks <span className="muted">{findings.length} to look at</span>
      </h3>
      {findings.length > 0 && (
        <>
          <p className="muted">
            Found by itself, so it can be wrong. You decide.
          </p>
          <ul className="sounds">
            {findings.map(({ atMs, what }, i) => (
              <li key={i}>
                <button
                  type="button"
                  className="comment-time mono"
                  aria-label={`Watch at ${timecode(atMs)}: ${what}`}
                  onClick={() => playback.playFrom(atMs - BEFORE_MS)}
                >
                  {timecode(atMs)}
                </button>
                <p>{what}</p>
              </li>
            ))}
          </ul>
        </>
      )}
      <Facts
        rows={FilmCheck.options.map((check) => {
          const [name, fine] = NAMES[check];
          const found = findings.filter((f) => f.check === check).length;
          if (!ran.includes(check)) return [name, "Could not be checked"];
          return [name, found > 0 ? `${found} to look at` : fine];
        })}
      />
    </section>
  );
}
