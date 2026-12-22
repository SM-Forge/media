import type { Language, ResearchInput } from "@media/schema";

const LANGUAGE_NAMES: Record<Language, string> = {
  en: "English",
  fr: "French",
};

/**
 * The research prompt (PRD FR-RS-1, FR-TP-3). It holds the owner's topic and
 * comment only: no secret, no path outside the app repo. Until V1-26 the
 * agent has no web access, so it is told to cite only sources it is sure of.
 */
export function researchPrompt(
  input: ResearchInput,
  repoPath?: string,
): string {
  const { topic } = input;
  const lines = [
    "You are the research step of a pipeline that makes one short vertical video (30–90 s) for a social-media channel.",
    "Write the research brief the script writer will work from.",
    "",
    `Working title: ${input.title}`,
    topic.type === "text"
      ? `Topic: ${topic.text}`
      : topic.type === "url"
        ? `Topic: the page at ${topic.url}`
        : "Topic: a promo for the app whose repository is described below.",
    `Language: write every text field in ${LANGUAGE_NAMES[input.language]}.`,
    "",
    "Rules:",
    "- You have no web access in this run. Do not try to open any URL.",
    "- `facts`: the key facts, each with one `source`: the public http(s) URL of a page that states it. Cite only pages you are sure exist and say this; when unsure, leave the fact out. Never invent a URL.",
    "- Every number you write outside `facts` (in `angle`, and in `app` if present) must also appear in one of the facts.",
    "- `topic`: one line naming the topic. `angle`: the single idea the video is built on.",
    "- `avoid`: claims the video must not make (unverifiable, outdated, exaggerated or legally risky).",
  ];
  if (topic.type === "url")
    lines.push(
      "- You cannot open the page: work only from what you reliably know about it, and add to `avoid` anything about it you could not check.",
    );
  if (repoPath)
    lines.push(
      "",
      `The app's repository is the folder ${repoPath}. It is read-only: read it with your file tools and never change, create or delete anything.`,
      "- Fill `app` from the repository: its features, the benefits for the user, the target user, and its key screens.",
      "- Cite a fact read from the repository as `repo:<path of the file inside the repository>`, for example `repo:README.md`.",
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
