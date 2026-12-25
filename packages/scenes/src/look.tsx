import type { BrandKit, LookName, Side } from "@media/schema";
import { createContext, useContext, useMemo, type ReactNode } from "react";
import { BrandProvider, useBrand } from "./brand.js";
import { brandTone, toneFor, tonePalette, type Tone } from "./looks.js";

/** How the scene on screen looks (V12-25). */
export interface Look extends Tone {
  name: LookName;
  sober: boolean;
}

const LookContext = createContext<Look | null>(null);

/** The look of a scene; none for the videos from before. */
export const useMaybeLook = (): Look | null => useContext(LookContext);

/** The look of a scene that needs one: the brand kit's own colours where the video has none. */
export function useLook(): Look {
  const { palette } = useBrand();
  const look = useContext(LookContext);
  return useMemo(() => {
    if (look) return look;
    const tone = brandTone(palette);
    return {
      ...tone,
      name: tone.side === "dark" ? "night" : "paper",
      sober: false,
    };
  }, [look, palette]);
}

/** Puts a scene on one side of a look: its tone, and the same colours as a brand for the scenes from before. */
export function LookProvider({
  name,
  side,
  sober,
  kit,
  children,
}: {
  name: LookName;
  side: Side;
  sober: boolean;
  kit: BrandKit;
  children: ReactNode;
}) {
  const [look, looked] = useMemo(() => {
    const tone = toneFor(name, side, kit.palette);
    return [
      { ...tone, name, sober },
      { ...kit, palette: tonePalette(tone) },
    ];
  }, [name, side, sober, kit]);
  return (
    <LookContext.Provider value={look}>
      <BrandProvider kit={looked}>{children}</BrandProvider>
    </LookContext.Provider>
  );
}
