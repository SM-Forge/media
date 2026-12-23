import { createContext, useContext, type ReactNode } from "react";

// V11-02e: with a presenter on screen for the whole video, the scenes are
// drawn in the area above it and the captions sit between the two.

/** The presenter's height, standing on the bottom edge. */
export const PRESENTER_HEIGHT = 660;
/** The captions' bottom edge, from the frame's bottom, with a presenter. */
export const PRESENTER_CAPTION_BOTTOM = 640;
/** Room for two caption lines above that. */
const CAPTION_BAND = 260;
const TOP = 220;

/** A scene's content box without a presenter (Stage's padding: 260 top, 520 bottom, 90 sides). */
export const FULL_BOX = { width: 900, height: 1140 } as const;

export interface Layout {
  /** The scene's content box is scaled by this to fit (1: the whole frame). */
  scale: number;
  /** Padding around the scaled box, in px: top and bottom. */
  top: number;
  bottom: number;
}

export const FULL_LAYOUT: Layout = { scale: 1, top: 260, bottom: 520 };

/** With a presenter: the same box, wider, scaled into the area above the captions. */
export const PRESENTER_LAYOUT: Layout = (() => {
  const bottom = PRESENTER_CAPTION_BOTTOM + CAPTION_BAND;
  return {
    scale: (1920 - TOP - bottom) / FULL_BOX.height,
    top: TOP,
    bottom,
  };
})();

const LayoutContext = createContext<Layout>(FULL_LAYOUT);

export function LayoutProvider({
  presenter,
  children,
}: {
  presenter: boolean;
  children: ReactNode;
}) {
  return (
    <LayoutContext.Provider value={presenter ? PRESENTER_LAYOUT : FULL_LAYOUT}>
      {children}
    </LayoutContext.Provider>
  );
}

export const useLayout = (): Layout => useContext(LayoutContext);
