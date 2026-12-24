import type { Language } from "@media/schema";
import { eq } from "drizzle-orm";
import { voice, voiceVersion } from "../db/schema.js";
import { RejectedError } from "../errors.js";
import type { Tx } from "../pipeline/steps.js";

/** A saved version a channel in `language` can speak with (FR-VO-8). */
export async function versionFor(
  tx: Tx,
  versionId: string,
  language: Language,
): Promise<{
  v: typeof voiceVersion.$inferSelect;
  name: string;
  language: Language;
}> {
  const [chosen] = await tx
    .select({ v: voiceVersion, name: voice.name, language: voice.language })
    .from(voiceVersion)
    .innerJoin(voice, eq(voice.id, voiceVersion.voiceId))
    .where(eq(voiceVersion.id, versionId))
    // Not deleted between this read and the channel's update.
    .for("share");
  if (!chosen) throw new RejectedError(`unknown voice version ${versionId}`);
  if (chosen.language !== language)
    throw new RejectedError(
      `${chosen.name} speaks ${chosen.language}; the channel is in ${language}`,
    );
  return chosen;
}
