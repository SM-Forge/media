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
/** The channel's own kit, before a look coloured it: what the other side starts from. */
const KitContext = createContext<BrandKit | null>(null);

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
    <KitContext.Provider value={kit}>
      <LookContext.Provider value={look}>
        <BrandProvider kit={looked}>{children}</BrandProvider>
      </LookContext.Provider>
    </KitContext.Provider>
  );
}

/** The other side of the scene's look, for a shot that holds two worlds (V12-26). */
export function OtherSide({ children }: { children: ReactNode }) {
  const look = useLook();
  const kit = useContext(KitContext);
  const side: Side = look.side === "dark" ? "light" : "dark";
  if (kit)
    return (
      <LookProvider name={look.name} side={side} sober={look.sober} kit={kit}>
        {children}
      </LookProvider>
    );
  return (
    <LookContext.Provider value={{ ...swapped(look), side }}>
      {children}
    </LookContext.Provider>
  );
}

/** Without a look there is one palette: its ink becomes the ground. */
const swapped = (look: Look): Look => ({
  ...look,
  ground: look.ink,
  glow: `color-mix(in srgb, ${look.ink} 78%, ${look.ground})`,
  ink: look.ground,
  dim: `color-mix(in srgb, ${look.ground} 66%, ${look.ink})`,
  line: `color-mix(in srgb, ${look.ground} 24%, ${look.ink})`,
});
