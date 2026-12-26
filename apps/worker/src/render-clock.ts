import { execProcess, withSignal } from "@media/agents";
import { dirname } from "node:path";
import { runTool } from "./audio/tools.js";

/** Remove MPEG-TS splice rounding on the 90 kHz clock without changing any H.264 packet payload. */
export async function restoreFrameClock(
  joined: string,
  output: string,
  fps: number,
  signal?: AbortSignal,
): Promise<void> {
  const ticks = 90_000 / fps;
  await runTool(
    signal ? withSignal(execProcess, signal) : execProcess,
    "ffmpeg",
    [
      "-v",
      "error",
      "-y",
      "-i",
      joined,
      "-map",
      "0:v:0",
      "-c:v",
      "copy",
      "-bsf:v",
      `setts=pts=round(PTS/${ticks})*${ticks}:dts=round(DTS/${ticks})*${ticks}:duration=${ticks}`,
      "-video_track_timescale",
      "90000",
      "-movflags",
      "+faststart",
      output,
    ],
    { cwd: dirname(output), timeoutMs: 120_000 },
  );
}
