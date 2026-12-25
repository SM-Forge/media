import type { SceneUse } from "@media/schema";
import type { ReactNode } from "react";
import { AbsoluteFill, Easing, random } from "remotion";
import { ease, lerp, useT } from "./time.js";

// V12-25: how one shot gives way to the next. The Studio chooses: never the
// same twice in a row, one flash in a video, and in a sober one a cut or a
// dissolve.

export type Into = "cut" | "whip" | "zoom" | "up" | "flash" | "dissolve";

/** The shot before stays under the one coming in for this long. */
export const OVERLAP_MS = 300;

export function transitions(
  scenes: readonly Pick<SceneUse, "id" | "scene">[],
  sober: boolean,
): Into[] {
  const chosen: Into[] = [];
  scenes.forEach((s, i) => {
    const quiet =
      s.scene.startsWith("silence@") ||
      scenes[i - 1]?.scene.startsWith("silence@");
    if (i === 0) chosen.push("cut");
    else if (quiet) chosen.push("dissolve");
    else if (sober)
      chosen.push(chosen[i - 1] === "dissolve" ? "cut" : "dissolve");
    else {
      const free = (["whip", "cut", "zoom", "up", "flash"] as const).filter(
        (k) =>
          k !== chosen[i - 1] &&
          k !== chosen[i - 2] &&
          (k !== "flash" || (i > 1 && !chosen.includes("flash"))),
      );
      chosen.push(free[Math.floor(random(`${s.id}${i}into`) * free.length)]!);
    }
  });
  return chosen;
}

export function Entrance({
  into,
  way,
  children,
}: {
  into: Into;
  /** Which side a whip comes from. */
  way: 1 | -1;
  children: ReactNode;
}) {
  const t = useT();
  const p =
    into === "dissolve"
      ? ease(t, 0, OVERLAP_MS / 1000, Easing.linear)
      : ease(t, 0, 0.26, Easing.out(Easing.exp));
  const moves = into === "whip" || into === "zoom" || into === "up";
  const transform = {
    whip: `translateX(${(1 - p) * 1080 * way}px) skewX(${(1 - p) * -9 * way}deg)`,
    zoom: `scale(${lerp(1.5, 1, p)})`,
    up: `translateY(${(1 - p) * 1500}px)`,
  }[into as "whip" | "zoom" | "up"];
  return (
    <AbsoluteFill
      style={{
        overflow: "hidden",
        ...(moves && p < 1 ? { transform } : {}),
        ...(moves && p < 0.97 ? { filter: `blur(${(1 - p) * 16}px)` } : {}),
        ...(into === "zoom" ? { opacity: Math.min(1, p * 3) } : {}),
        ...(into === "dissolve" ? { opacity: p } : {}),
      }}
    >
      {children}
      {into === "flash" && (
        <AbsoluteFill
          style={{ background: "white", opacity: (1 - ease(t, 0, 0.3)) * 0.9 }}
        />
      )}
    </AbsoluteFill>
  );
}
