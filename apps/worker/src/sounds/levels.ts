import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Exec } from "@media/agents";
import {
  heardChoice,
  type PlacedSound,
  type PreviewInput,
} from "@media/schema";
import { decodeSamples } from "../audio/mix.js";
import { soundCoverage } from "../checks/sound.js";
import type { JobContext } from "../handlers.js";

/** Set one gain for every choice so a swap in the browser also stays under the voice. */
export async function quietSounds(
  exec: Exec,
  ctx: JobContext,
  take: PreviewInput["voice"],
  sounds: readonly PlacedSound[],
  local: ReadonlyMap<string, string>,
): Promise<PlacedSound[]> {
  const coverage = soundCoverage(take.words);
  const decoded = new Map<string, Float32Array>();
  const load = async (id: string) => {
    const saved = decoded.get(id);
    if (saved) return saved;
    ctx.signal.throwIfAborted();
    let file = local.get(id);
    if (!file) {
      file = `coverage-${decoded.size}`;
      const url = await ctx.studio.assetUrl(id);
      await writeFile(join(ctx.workdir, file), await ctx.studio.download(url));
    }
    const pcm = await decodeSamples(exec, ctx.workdir, file);
    decoded.set(id, pcm);
    return pcm;
  };

  const result: PlacedSound[] = [];
  for (const sound of sounds) {
    let gainDb = sound.gainDb;
    for (const choice of sound.choices) {
      const measure = coverage(heardChoice(sound, choice));
      if (!measure) continue;
      const voice = await load(take.audioAssetId);
      const found = measure(voice, await load(choice.assetId));
      if (found) gainDb = Math.min(gainDb, found.gainDb);
    }
    result.push(gainDb === sound.gainDb ? sound : { ...sound, gainDb });
  }
  return result;
}
