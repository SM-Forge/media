import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { restoreFrameClock } from "../src/render-clock.js";

const available = ["ffmpeg", "ffprobe"].every(
  (bin) => spawnSync(bin, ["-version"]).status === 0,
);
const ffmpeg = (...args: string[]) =>
  execFileSync("ffmpeg", ["-v", "error", "-y", ...args], { encoding: "utf8" });

test.runIf(available)(
  "V12-51 snaps splice timestamps without changing pictures or the take's clock",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "render-clock-"));
    const shifted = join(dir, "joined.mp4");
    const fixed = join(dir, "fixed.mp4");
    const sound = join(dir, "sound.mp4");
    try {
      ffmpeg(
        "-f",
        "lavfi",
        "-i",
        "testsrc2=s=64x64:r=30:d=2",
        "-c:v",
        "libx264",
        "-x264-params",
        "b-adapt=0:bframes=2",
        "-enc_time_base",
        "1:90000",
        "-bsf:v",
        "setts=pts=PTS-gte(N\\,30):dts=DTS-gte(N\\,30)",
        "-video_track_timescale",
        "90000",
        shifted,
      );
      await restoreFrameClock(shifted, fixed, 30);
      ffmpeg(
        "-i",
        fixed,
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=440:sample_rate=48000:duration=2",
        "-map",
        "0:v:0",
        "-map",
        "1:a:0",
        "-c:v",
        "copy",
        "-c:a",
        "aac",
        sound,
      );
      const probe = (input: string) =>
        JSON.parse(
          execFileSync(
            "ffprobe",
            [
              "-v",
              "error",
              "-show_packets",
              "-show_streams",
              "-of",
              "json",
              input,
            ],
            { encoding: "utf8" },
          ),
        ) as {
          packets: {
            stream_index: number;
            pts: number;
            dts: number;
            duration: number;
          }[];
          streams: { start_time: string; duration: string }[];
        };
      const movie = probe(sound);
      const video = movie.packets.filter((p) => p.stream_index === 0);
      expect(video).toHaveLength(60);
      expect(probe(shifted).packets.some((p) => p.pts % 3000 !== 0)).toBe(true);
      expect(video.map((p) => p.pts).sort((a, b) => a - b)).toEqual(
        Array.from({ length: 60 }, (_, i) => i * 3000),
      );
      expect(video.map((p) => p.dts)).toEqual(
        Array.from({ length: 60 }, (_, i) => (i - 2) * 3000),
      );
      expect(video.every((p) => p.duration === 3000)).toBe(true);
      for (const track of movie.streams) {
        expect(track.start_time).toBe("0.000000");
        expect(track.duration).toBe("2.000000");
      }
      const hashes = (path: string) =>
        ffmpeg(
          "-i",
          path,
          "-map",
          "0:v:0",
          "-fps_mode",
          "passthrough",
          "-f",
          "framemd5",
          "-",
        )
          .split("\n")
          .filter((l) => l.includes(","))
          .map((l) => l.split(",").at(-1));
      expect(hashes(sound)).toEqual(hashes(shifted));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);
