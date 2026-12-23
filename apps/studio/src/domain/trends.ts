import {
  titleKey,
  topicKeys,
  type TopicInput,
  type TrendTopic,
} from "@media/schema";

/** Suggestions are not offered again for this long, whatever the owner did with them. */
export const SUGGESTION_MEMORY_DAYS = 30;
/** The agent sees this many of the channel's latest video titles. */
export const PAST_TITLES = 50;
/** The Studio passes at most this many exclude keys (the schema's limit). */
export const MAX_EXCLUDE_KEYS = 20_000;

/**
 * The keys of a video the channel already made (PRD FR-TP-2: no duplicate of
 * a past video): its title, and its topic's URL or text.
 */
export function videoKeys(v: { title: string; topic: TopicInput }): string[] {
  const keys = topicKeys({
    title: v.title,
    ...(v.topic.type === "url" ? { url: v.topic.url } : {}),
  });
  const text = v.topic.type === "text" ? titleKey(v.topic.text) : undefined;
  return [...new Set(text ? [...keys, text] : keys)];
}

/**
 * Topics of a finished scan that are still new: a topic whose keys were
 * seen since the scan started (another scan, a new video) is dropped, and
 * ranks start at 1, best first.
 */
export function freshTopics(
  topics: readonly TrendTopic[],
  seen: ReadonlySet<string>,
): (TrendTopic & { rank: number })[] {
  const taken = new Set(seen);
  const out: (TrendTopic & { rank: number })[] = [];
  for (const t of topics) {
    if (t.keys.some((k) => taken.has(k))) continue;
    for (const k of t.keys) taken.add(k);
    out.push({ ...t, rank: out.length + 1 });
  }
  return out;
}

/** A video title from a topic title: at most 120 characters (VideoCreate). */
export function videoTitle(title: string): string {
  const flat = title.replace(/\s+/g, " ").trim();
  return flat.length > 120 ? `${flat.slice(0, 119).trimEnd()}…` : flat;
}
