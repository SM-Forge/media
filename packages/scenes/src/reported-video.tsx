import { useEffect, useLayoutEffect, useRef } from "react";
import {
  AbsoluteFill,
  continueRender,
  delayRender,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import {
  StoryboardVideo,
  type StoryboardVideoProps,
} from "./storyboard-video.js";
import { shownTexts, TEXTS_EVERY, textsLine } from "./texts.js";

export interface ReportedVideoProps extends StoryboardVideoProps {
  /** Say in the browser's console which texts are on screen (V12-47). */
  reportTexts?: boolean;
}

/**
 * The final film, which can report its texts while it is drawn. The report
 * only reads the page: a film with it and one without are the same, and
 * nothing that goes wrong in it reaches the render.
 */
export function ReportedVideo({
  reportTexts = false,
  ...video
}: ReportedVideoProps) {
  const frame = useCurrentFrame();
  const { width, height } = useVideoConfig();
  const page = useRef<HTMLDivElement>(null);
  const pending = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (reportTexts && frame % TEXTS_EVERY === 0)
      pending.current = delayRender("texts on screen");
  }, [reportTexts, frame]);
  useEffect(() => {
    const drawn = pending.current;
    if (drawn === null) return;
    pending.current = null;
    // On the first frame of each part Remotion moves the page from an
    // offscreen portal into its canvas in a passive effect. Hold the frame
    // from layout, but measure after that move and the scene's own fitting.
    setTimeout(async () => {
      try {
        await document.fonts?.ready;
        const screen = { left: 0, top: 0, right: width, bottom: height };
        console.log(
          textsLine({ frame, texts: shownTexts(page.current!, screen) }),
        );
      } catch (error) {
        console.warn("the texts on screen could not be read", error);
      } finally {
        continueRender(drawn);
      }
    }, 0);
  }, [reportTexts, frame, width, height]);
  return (
    <AbsoluteFill ref={page}>
      <StoryboardVideo {...video} />
    </AbsoluteFill>
  );
}
