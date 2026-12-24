import { useSyncExternalStore } from "react";
import { AS_MADE, type Tone } from "./voice-draft.js";

// One player for every sound of the Voice Lab: starting one stops the other,
// so takes are compared one after the other. The tone goes through two
// filters at the frequencies of the worker's polish chain (TRD §7).

interface State {
  /** What plays, by the caller's own name for it. */
  key: string | null;
  loading: boolean;
  /** From 0 to 1. */
  progress: number;
}
const IDLE: State = { key: null, loading: false, progress: 0 };

export class TakePlayer {
  state = IDLE;
  #listeners = new Set<() => void>();
  #audio: HTMLAudioElement | null = null;
  #context: AudioContext | null = null;
  #low: BiquadFilterNode | null = null;
  #high: BiquadFilterNode | null = null;
  #timer = 0;
  #failed: (error: Error) => void = () => undefined;

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  };
  #set(change: Partial<State>) {
    this.state = { ...this.state, ...change };
    for (const listener of this.#listeners) listener();
  }

  /** Browsers allow sound only after a click: call it there when the sound comes later. */
  wake = () => {
    this.#element();
    void this.#context?.resume();
  };
  #element(): HTMLAudioElement {
    if (this.#audio) return this.#audio;
    const audio = new Audio();
    // The filters may read a file of another origin only when it allows it.
    audio.crossOrigin = "anonymous";
    audio.addEventListener("ended", this.stop);
    audio.addEventListener("error", () => {
      if (this.state.key) this.#fail(new Error("the file could not be read"));
    });
    if (typeof AudioContext !== "undefined") {
      const context = new AudioContext();
      const filter = (frequency: number, q: number) => {
        const node = context.createBiquadFilter();
        node.type = "peaking";
        node.frequency.value = frequency;
        node.Q.value = q;
        return node;
      };
      this.#low = filter(250, 1);
      this.#high = filter(3_500, 1.2);
      context
        .createMediaElementSource(audio)
        .connect(this.#low)
        .connect(this.#high)
        .connect(context.destination);
      this.#context = context;
    }
    this.#audio = audio;
    return audio;
  }

  #fail(error: Error) {
    this.stop();
    this.#failed(error);
  }

  /** Plays the file `url` gives, or stops it if it is what plays. */
  toggle = async (
    key: string,
    url: () => Promise<string>,
    { tone = AS_MADE, onError }: { tone?: Tone; onError: (e: Error) => void },
  ) => {
    const again = this.state.key === key;
    this.stop();
    if (again) return;
    const audio = this.#element();
    this.wake();
    this.#failed = onError;
    this.#set({ key, loading: true, progress: 0 });
    try {
      const src = await url();
      // Something else was started, or it was stopped, while this one loaded.
      if (this.state.key !== key) return;
      audio.src = src;
      this.setTone(tone);
      await audio.play();
      if (this.state.key !== key) return;
      this.#set({ loading: false });
      this.#tick();
    } catch (error) {
      if (this.state.key === key) this.#fail(error as Error);
    }
  };

  stop = () => {
    cancelAnimationFrame(this.#timer);
    this.#audio?.pause();
    if (this.state.key) this.#set(IDLE);
  };

  setTone = ({ warmth, clarity, rate }: Tone) => {
    if (this.#low) this.#low.gain.value = 1.5 * warmth;
    if (this.#high) this.#high.gain.value = 1.25 * clarity;
    // Loading a file sets the speed back to the default one.
    if (this.#audio)
      this.#audio.defaultPlaybackRate = this.#audio.playbackRate = rate;
  };

  #tick = () => {
    const audio = this.#audio!;
    if (!this.state.key) return;
    const progress = audio.duration ? audio.currentTime / audio.duration : 0;
    if (progress !== this.state.progress) this.#set({ progress });
    this.#timer = requestAnimationFrame(this.#tick);
  };
}

export const player = new TakePlayer();

export function usePlaying<T extends string | number | boolean | null>(
  pick: (state: State) => T,
): T {
  return useSyncExternalStore(player.subscribe, () => pick(player.state));
}
