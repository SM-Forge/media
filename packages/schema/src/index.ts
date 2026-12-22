// Zod schemas land here in V1-02 (TRD §4.3). The skeleton exports the shared
// constants other workspaces already rely on.
export const STORYBOARD_SCHEMA_VERSION = 1 as const;

export const LANGUAGES = ["en", "fr"] as const;
export type Language = (typeof LANGUAGES)[number];

export function isLanguage(value: string): value is Language {
  return (LANGUAGES as readonly string[]).includes(value);
}
