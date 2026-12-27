import interUrl from "@fontsource-variable/inter/files/inter-latin-wght-normal.woff2";
import monoUrl from "@fontsource-variable/jetbrains-mono/files/jetbrains-mono-latin-wght-normal.woff2";
import serifItalicUrl from "@fontsource/instrument-serif/files/instrument-serif-latin-400-italic.woff2";
import { useEffect, useRef, useState } from "react";
import {
  AbsoluteFill,
  cancelRender,
  Composition,
  continueRender,
  delayRender,
  Freeze,
  registerRoot,
} from "remotion";
import { generateLook, safeZoneFor, type Storyboard } from "@media/schema";
import {
  ACCENT_SERIF,
  DEFAULT_BRAND_KIT,
  StoryboardVideo,
  type SceneVisual,
} from "../../src/index.js";
import { linesOnScreen, type Line } from "./lines.js";
import { PICTURE, type Sample } from "./samples.js";

// V12-98: draws every sample at many moments in one page and says where its
// lines of text are. Nothing is photographed, so thousands of frames take
// seconds. Only the test uses it.

/** A frame every half second: what is read stands at least that long. */
const EVERY = 15;
/** Px in half a second. */
const PASSING = 100;
export const MARK = "@@clear ";
const FPS = 30;

const AVATAR = generateLook("clear", {
  accent: DEFAULT_BRAND_KIT.palette.accent,
  fg: DEFAULT_BRAND_KIT.palette.fg,
});
const VISUALS: SceneVisual[] = [
  {
    kind: "image",
    assetId: PICTURE,
    shows: "a picture",
    source: "https://commons.wikimedia.org/wiki/An_example",
    licence: "CC BY 4.0",
    credit: "A Photographer With A Long Name",
    width: 1200,
    height: 1500,
    url: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='1200' height='1500'/%3E",
  },
];

const film = (s: Sample): Storyboard =>
  ({
    schemaVersion: 1,
    channelId: "example",
    language: "en",
    width: 1080,
    height: 1920,
    fps: FPS,
    audio: { assetId: "example", durationMs: s.seconds * 1000 },
    captions: { style: "pop", words: [] },
    look: "night",
    scenes: [
      {
        id: "s1",
        scene: s.scene,
        startMs: 0,
        endMs: s.seconds * 1000,
        side: s.side,
        props: s.props,
      },
    ],
  }) as unknown as Storyboard;

function Measure({ samples }: { samples: Sample[] }) {
  const [handle] = useState(() => delayRender("measuring"));
  const [ready, setReady] = useState(false);
  const [at, setAt] = useState({ sample: 0, frame: 0 });
  const page = useRef<HTMLDivElement>(null);
  const before = useRef<Map<string, Line>>(new Map());
  const sample = samples[at.sample];

  useEffect(() => {
    const kit = DEFAULT_BRAND_KIT;
    const faces = [
      new FontFace(kit.font, `url(${interUrl})`, { weight: "100 900" }),
      new FontFace(kit.mono, `url(${monoUrl})`, { weight: "100 800" }),
      new FontFace(ACCENT_SERIF, `url(${serifItalicUrl})`, {
        style: "italic",
        weight: "400",
      }),
    ];
    Promise.all(faces.map((f) => f.load()))
      .then((loaded) => {
        for (const f of loaded) document.fonts.add(f);
        setReady(true);
      })
      .catch((error: unknown) => cancelRender(error));
  }, []);

  useEffect(() => {
    if (!ready) return;
    if (!sample) {
      continueRender(handle);
      return;
    }
    const lines = linesOnScreen(page.current!);
    // What was not there half a second ago is still coming in, and what has
    // gone far since then is passing by.
    const read = lines.filter((l) => {
      const was = before.current.get(`${l.nth} ${l.text}`);
      return was && Math.abs(was.top - l.top) < PASSING;
    });
    before.current = new Map(lines.map((l) => [`${l.nth} ${l.text}`, l]));
    console.log(
      MARK + JSON.stringify({ id: sample.id, frame: at.frame, lines: read }),
    );
    const next = at.frame + EVERY;
    if (next < sample.seconds * FPS) setAt({ ...at, frame: next });
    else {
      before.current = new Map();
      setAt({ sample: at.sample + 1, frame: 0 });
    }
  }, [ready, at, sample, handle]);

  return (
    <AbsoluteFill ref={page}>
      {ready && sample && (
        <Freeze frame={at.frame} key={sample.id}>
          <StoryboardVideo
            storyboard={film(sample)}
            brandKit={DEFAULT_BRAND_KIT}
            audioSrc={null}
            zone={safeZoneFor([])}
            avatar={AVATAR}
            presenter={sample.presenter}
            // A clip would be read from a file; its frame stands there without.
            visuals={sample.scene.startsWith("clip@") ? [] : VISUALS}
          />
        </Freeze>
      )}
    </AbsoluteFill>
  );
}

registerRoot(() => (
  <Composition
    id="clear"
    component={Measure}
    width={1080}
    height={1920}
    fps={FPS}
    durationInFrames={900}
    defaultProps={{ samples: [] as Sample[] }}
  />
));
