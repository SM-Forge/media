import type { DrawingGround } from "@media/schema";

/** V12-27: the light and air behind a drawing, as data; `look` is the video's own ground. */
export const DRAWING_LIGHT: Record<Exclude<DrawingGround, "look">, string> = {
  night:
    "radial-gradient(1200px 1100px at 50% 28%, #1b2c5c 0%, #0b1230 48%, #05070f 100%)",
  dusk: "linear-gradient(#2a2350 0%, #7a3f63 34%, #d9764f 58%, #f2b36a 74%, #6b4a45 76%, #2b2026 100%)",
  deep: "radial-gradient(1000px 1300px at 62% -5%, #57c1cf 0%, #1c7390 30%, #0b3a5c 62%, #051a30 100%)",
  lamplight:
    "radial-gradient(1000px 1000px at 55% 30%, #8a5a2e 0%, #45291a 42%, #180f0d 100%)",
  paper:
    "radial-gradient(1300px 1300px at 40% 25%, #fbf4e3 0%, #ecdfc4 60%, #cfbd99 100%)",
  day: "linear-gradient(#8fc7ea 0%, #cfe8f4 42%, #f6f3e6 70%, #e4dcc6 100%)",
};
