import {
  COVER_TITLE_MAX,
  HASHTAG_COUNT,
  POST_LIMITS,
  type Language,
  type PackPlatform,
  type PublishPackInput,
} from "@media/schema";

export const LANGUAGE_NAMES: Record<Language, string> = {
  en: "English",
  fr: "French",
};

const PLATFORM_RULES: Record<PackPlatform, string> = {
  instagram: `- \`posts.instagram.caption\`: an Instagram Reels caption. The first line must make people stop scrolling.`,
  tiktok: `- \`posts.tiktok.caption\`: a TikTok caption, shorter and more direct than an Instagram one.`,
  youtube_shorts: `- \`posts.youtube_shorts.title\`: a YouTube Shorts title of at most ${POST_LIMITS.youtube_shorts.title} characters, with no hashtag. \`posts.youtube_shorts.description\`: a short description. Never use < or > in either.`,
};

/**
 * The publish-pack prompt (PRD FR-PP-1). It holds the approved script, the
 * channel's STYLE.md, platforms and CTA keyword, and the owner's comment:
 * no secret.
 */
export function publishPrompt(input: PublishPackInput): string {
  const language = LANGUAGE_NAMES[input.language];
  const captionMax = Math.min(
    POST_LIMITS.instagram.caption,
    POST_LIMITS.tiktok.caption,
  );
  const lines = [
    "You are the publish-pack step of a pipeline that makes one short vertical video (30–90 s) for a social-media channel.",
    "The video is done. Write what the owner pastes when posting it, from the voice-over script below.",
    "",
    `Title: ${input.title}`,
    `Language: write everything in ${language}, and only in ${language}.`,
    "",
    "Rules:",
    `- \`coverTitle\`: the words on the cover image, at most ${COVER_TITLE_MAX} characters (a few big words; the hook works well).`,
    `- \`hashtags\`: ${HASHTAG_COUNT.min}–${HASHTAG_COUNT.max} different hashtags (\`#\` then letters, digits or _, no spaces), from broad to niche. They are added after every caption and description; do not write them in the texts.`,
    ...input.platforms.map((p) => PLATFORM_RULES[p]),
    `- Write a post only for these platforms: ${input.platforms.join(", ")}.`,
    input.ctaKeyword === null
      ? "- The video has nothing to send: no text asks viewers to comment a keyword or promises them anything. Where it feels natural, a text ends on the video's own question or thought."
      : `- Each caption and description names the keyword ${input.ctaKeyword}, as in the video's CTA (for example "Comment ${input.ctaKeyword} …").`,
    `- Keep each caption under ${captionMax - 200} characters, and each description under ${POST_LIMITS.youtube_shorts.description - 200}.`,
    "- Say only what the script says: no new facts and no new numbers.",
    "- When the script asks viewers for an answer in the comments and does not say it, no text gives it away, the cover neither.",
  ];
  if (input.styleMd.trim())
    lines.push(
      "",
      "The channel's STYLE.md (its rules win over the defaults above, except the language, the facts, the keyword and the limits):",
      input.styleMd.trim(),
    );
  lines.push(
    "",
    "Script (JSON):",
    JSON.stringify(
      {
        chosenHook: input.script.chosenHook,
        hooks: input.script.hooks.map((h) => h.text),
        sections: input.script.sections,
      },
      null,
      2,
    ),
  );
  if (input.comment)
    lines.push(
      "",
      "The owner asked for a new version with this comment; follow it:",
      input.comment,
    );
  lines.push("", "Answer with the JSON object only.");
  return lines.join("\n");
}
