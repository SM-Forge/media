// Deterministic stand-in for the voice step: ~2.6 words/s narration, so T5
// tests the agents, not TTS. Section windows are proportional to word counts.
export const WORDS_PER_SECOND = 2.6;

export function sectionTimings(sections) {
  const words = [];
  const timings = [];
  let cursor = 0;
  for (const s of sections) {
    const w = s.text.split(/\s+/).filter(Boolean);
    const ms = Math.round((w.length / WORDS_PER_SECOND) * 1000);
    const per = ms / w.length;
    w.forEach((text, i) =>
      words.push({
        text,
        startMs: Math.round(cursor + i * per),
        endMs: Math.round(cursor + (i + 1) * per),
        highlight: false,
      }),
    );
    timings.push({
      kind: s.kind,
      text: s.text,
      startMs: cursor,
      endMs: cursor + ms,
    });
    cursor += ms;
  }
  return { timings, durationMs: cursor, words };
}

export function assemble(scenes, durationMs, words, channel) {
  return {
    schemaVersion: 1,
    channelId: channel.id,
    language: channel.language,
    width: 1080,
    height: 1920,
    fps: 30,
    audio: { assetId: "fixture-audio", durationMs },
    captions: { style: "default", words },
    scenes,
  };
}
