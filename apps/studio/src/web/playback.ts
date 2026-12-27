import {
  useEffect,
  useState,
  useSyncExternalStore,
  type SyntheticEvent,
} from "react";

// One transport for everything that plays at a gate: the voice take, the
// final MP4 (HTML media) and the preview (Remotion Player).

/** Every video is 30 frames a second (TRD §8). */
export const FPS = 30;
export const RATES = [0.5, 0.75, 1, 1.25, 1.5, 2] as const;

/** What plays: the store asks it for the time and tells it what to do. */
export interface Engine {
  durationMs: number;
  now: () => number;
  /** With the tap that asks for it: an iPhone lets the preview sound only then. */
  play: (tap?: SyntheticEvent) => void;
  pause: () => void;
  seek: (ms: number) => void;
  /** Volume from 0 to 1. */
  sound: (volume: number, muted: boolean) => void;
  rate: (rate: number) => void;
  fullscreen?: () => void;
}

export interface PlaybackState {
  ready: boolean;
  ms: number;
  durationMs: number;
  playing: boolean;
  rate: number;
  volume: number;
  muted: boolean;
  /** Set in two presses: where it starts, then where it ends (`null` until then). */
  loop: { startMs: number; endMs: number | null } | null;
  /** How often it was sent to another moment: a sheet over the film closes then. */
  jumps: number;
}

/** The frame on screen at `ms`; a seek to a frame lands just inside it. */
export const frameAt = (ms: number) => Math.floor((ms * FPS) / 1000 + 0.05);

const clamp = (n: number, min: number, max: number) =>
  Math.min(max, Math.max(min, n));

export class Playback {
  state: PlaybackState = {
    ready: false,
    ms: 0,
    durationMs: 0,
    playing: false,
    rate: 1,
    volume: 1,
    muted: false,
    loop: null,
    jumps: 0,
  };
  #engine: Engine | null = null;
  #listeners = new Set<() => void>();
  #timer = 0;

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  };

  #set(change: Partial<PlaybackState>) {
    this.state = { ...this.state, ...change };
    for (const listener of this.#listeners) listener();
  }

  /** Starts at 0, with the speed and the sound of what played before. */
  attach(engine: Engine): () => void {
    this.#engine = engine;
    const { rate, volume, muted } = this.state;
    this.#set({
      ready: true,
      ms: 0,
      durationMs: engine.durationMs,
      playing: false,
      loop: null,
    });
    engine.rate(rate);
    engine.sound(volume, muted);
    return () => {
      if (this.#engine !== engine) return;
      this.#engine = null;
      cancelAnimationFrame(this.#timer);
      this.#set({ ready: false, playing: false, ms: 0, durationMs: 0 });
    };
  }

  /** The engine says it plays or stopped, whoever asked it to. */
  started = () => {
    cancelAnimationFrame(this.#timer);
    this.#set({ playing: true });
    this.#tick();
  };
  stopped = () => {
    cancelAnimationFrame(this.#timer);
    if (this.#engine) this.#set({ playing: false, ms: this.#engine.now() });
  };

  #tick = () => {
    if (!this.#engine || !this.state.playing) return;
    const { loop } = this.state;
    const ms = this.#engine.now();
    if (loop?.endMs && ms >= loop.endMs) this.#move(loop.startMs);
    else if (ms !== this.state.ms) this.#set({ ms });
    this.#timer = requestAnimationFrame(this.#tick);
  };

  toggle = (tap?: SyntheticEvent) => {
    if (!this.#engine) return;
    if (this.state.playing) this.#engine.pause();
    else {
      // From its end, it starts over.
      if (this.state.ms >= this.state.durationMs - 1000 / FPS) this.#move(0);
      this.#engine.play(tap);
    }
  };
  seek = (ms: number) => {
    if (!this.#engine) return;
    this.#move(ms);
    this.#set({ jumps: this.state.jumps + 1 });
  };
  #move(ms: number) {
    if (!this.#engine) return;
    const to = clamp(Math.round(ms), 0, this.state.durationMs);
    this.#engine.seek(to);
    this.#set({ ms: to });
  }
  /** Plays from there, whatever it was doing. */
  playFrom = (ms: number, tap?: SyntheticEvent) => {
    this.seek(ms);
    if (!this.state.playing) this.#engine?.play(tap);
  };
  nudge = (ms: number) => this.seek(this.state.ms + ms);
  /** To the start of a frame before or after the one on screen. */
  stepFrames = (frames: number) => {
    if (this.state.playing) this.#engine?.pause();
    const frame = frameAt(this.state.ms) + frames;
    this.seek(Math.ceil((frame * 1000) / FPS));
  };
  setRate = (rate: number) => {
    this.#engine?.rate(rate);
    this.#set({ rate });
  };
  setSound = (volume: number, muted: boolean) => {
    this.#engine?.sound(volume, muted);
    this.#set({ volume, muted });
  };
  toggleMute = () => this.setSound(this.state.volume, !this.state.muted);
  /** Start here, then end here, then no loop. */
  pressLoop = () => {
    const { loop, ms } = this.state;
    if (!loop) this.#set({ loop: { startMs: ms, endMs: null } });
    else if (loop.endMs === null && ms > loop.startMs)
      this.#set({ loop: { ...loop, endMs: ms } });
    else this.#set({ loop: null });
  };
  /** The whole of it again and again: a little before its end, where it would stop. */
  toggleLoopAll = () =>
    this.#set({
      loop: this.state.loop
        ? null
        : { startMs: 0, endMs: Math.max(1, this.state.durationMs - 100) },
    });
  fullscreen = () => this.#engine?.fullscreen?.();
}

/** Part of the state; the component renders again only when that part changes. */
export function usePlayback<T extends string | number | boolean | null>(
  playback: Playback,
  pick: (state: PlaybackState) => T,
): T {
  return useSyncExternalStore(playback.subscribe, () => pick(playback.state));
}

/** An iPhone fills its screen with a video by a name of its own, and with nothing else. */
function fillScreen(video: HTMLVideoElement) {
  if (video.requestFullscreen) void video.requestFullscreen();
  else
    (
      video as HTMLVideoElement & { webkitEnterFullscreen: () => void }
    ).webkitEnterFullscreen();
}

/** Plays an `<audio>` or `<video>`: give it the returned ref and its duration. */
export function useMedia(playback: Playback, durationMs: number) {
  const [media, setMedia] = useState<HTMLMediaElement | null>(null);
  useEffect(() => {
    if (!media) return;
    const detach = playback.attach({
      durationMs,
      now: () => media.currentTime * 1000,
      // Refused when nothing is loaded yet: the button stays on Play.
      play: () => void media.play()?.catch(playback.stopped),
      pause: () => media.pause(),
      seek: (ms) => {
        media.currentTime = ms / 1000;
      },
      sound: (volume, muted) => {
        media.volume = volume;
        media.muted = muted;
      },
      rate: (rate) => {
        media.playbackRate = rate;
      },
      ...(media instanceof HTMLVideoElement
        ? { fullscreen: () => fillScreen(media) }
        : {}),
    });
    // The file's address was renewed: carry on where it was.
    const resume = () => {
      if (playback.state.ms > 0) media.currentTime = playback.state.ms / 1000;
    };
    media.addEventListener("loadedmetadata", resume);
    media.addEventListener("play", playback.started);
    media.addEventListener("pause", playback.stopped);
    media.addEventListener("ended", playback.stopped);
    return () => {
      media.removeEventListener("loadedmetadata", resume);
      media.removeEventListener("play", playback.started);
      media.removeEventListener("pause", playback.stopped);
      media.removeEventListener("ended", playback.stopped);
      detach();
    };
  }, [media, playback, durationMs]);
  return setMedia;
}
