import {
  SAMPLE_MAX_BYTES,
  SAMPLE_MIN_MS,
  type SampleQuality,
} from "@media/schema";

// Samples of the owner's voice (PRD FR-VO-6): recorded here or uploaded,
// checked in the browser, and never sent anywhere but to the private bucket.

const RATE = 48_000;
/** A recording stops by itself after 3 min. */
export const RECORDING_MAX_MS = 180_000;

export interface Recording {
  /** Ends the recording; answers a WAV file. */
  stop: () => Promise<Blob>;
  /** Ends it and forgets it. */
  cancel: () => void;
}

/** Listens to the microphone as it is: a call's clean-up would spoil the clone. */
export async function record(): Promise<Recording> {
  // Over plain http, as on a phone, a browser gives no microphone.
  if (!(navigator.mediaDevices as MediaDevices | undefined))
    throw new Error(
      "You can't record from here. Open the Studio on the computer.",
    );
  const stream = await navigator.mediaDevices
    .getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
    })
    .catch((error: unknown) => {
      throw new Error(
        (error as Error).name === "NotAllowedError"
          ? "The browser may not use the microphone. Allow it beside the address, then try again."
          : "No microphone was found.",
      );
    });
  const recorder = new MediaRecorder(stream, { audioBitsPerSecond: 256_000 });
  const chunks: Blob[] = [];
  recorder.addEventListener("dataavailable", (e) => chunks.push(e.data));
  const ended = new Promise<void>((resolve) =>
    recorder.addEventListener("stop", () => resolve()),
  );
  recorder.start();
  const end = () => {
    if (recorder.state !== "inactive") recorder.stop();
    for (const track of stream.getTracks()) track.stop();
  };
  return {
    cancel: end,
    stop: async () => {
      end();
      await ended;
      return wav(await decode(new Blob(chunks, { type: recorder.mimeType })));
    },
  };
}

/** The sound of a file, as one channel at 48 kHz. */
export async function decode(file: Blob): Promise<Float32Array> {
  const buffer = await new OfflineAudioContext(1, 1, RATE)
    .decodeAudioData(await file.arrayBuffer())
    .catch(() => {
      throw new Error("This file has no sound the browser can read.");
    });
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, i) =>
    buffer.getChannelData(i),
  );
  if (channels.length === 1) return channels[0]!;
  return channels[0]!.map(
    (_, i) => channels.reduce((sum, c) => sum + c[i]!, 0) / channels.length,
  );
}

/** 16-bit mono WAV at 48 kHz. */
export function wav(samples: Float32Array): Blob {
  const view = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const text = (at: number, value: string) =>
    [...value].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  text(0, "RIFF");
  view.setUint32(4, 36 + samples.length * 2, true);
  text(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, RATE, true);
  view.setUint32(28, RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, "data");
  view.setUint32(40, samples.length * 2, true);
  samples.forEach((s, i) =>
    view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, s)) * 0x7fff, true),
  );
  return new Blob([view], { type: "audio/wav" });
}

/** How a sample sounds: loud enough, not distorted, and well above its background. */
export function qualityOf(samples: Float32Array): SampleQuality {
  const frame = RATE / 20; // 50 ms
  const levels: number[] = [];
  let clipped = 0;
  for (let at = 0; at + frame <= samples.length; at += frame) {
    let sum = 0;
    for (const s of samples.subarray(at, at + frame)) {
      sum += s * s;
      if (Math.abs(s) > 0.99) clipped += 1;
    }
    levels.push(10 * Math.log10(Math.max(sum / frame, 1e-10)));
  }
  levels.sort((a, b) => a - b);
  const at = (share: number) => levels[Math.floor(levels.length * share)] ?? 0;
  if (clipped > samples.length / 2_000) return "clipped";
  if (at(0.9) < -40) return "quiet";
  return at(0.9) - at(0.1) < 20 ? "noisy" : "clean";
}

/** The length and the quality of a sample, or why it cannot be one. */
export async function checkSample(
  file: Blob,
): Promise<{ durationMs: number; quality: SampleQuality }> {
  if (file.size > SAMPLE_MAX_BYTES)
    throw new Error(
      `It is over ${SAMPLE_MAX_BYTES / 1024 / 1024} MB. Cut out a minute of it.`,
    );
  const samples = await decode(file);
  const durationMs = Math.round((samples.length / RATE) * 1000);
  if (durationMs < SAMPLE_MIN_MS)
    throw new Error(
      `It is ${Math.round(durationMs / 1000)} seconds long. A sample needs at least ${SAMPLE_MIN_MS / 1000}, and 30 is better.`,
    );
  return { durationMs, quality: qualityOf(samples) };
}
