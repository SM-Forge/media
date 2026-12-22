// JSON logs on stdout (NFR-5). Never log tokens, prompts, presigned URLs or voice data.
export type Log = (
  level: "info" | "warn" | "error",
  msg: string,
  fields?: Record<string, unknown>,
) => void;

const LEVELS = { info: 30, warn: 40, error: 50 } as const;

export const jsonLog: Log = (level, msg, fields = {}) => {
  process.stdout.write(
    `${JSON.stringify({ level: LEVELS[level], time: Date.now(), msg, ...fields })}\n`,
  );
};

export const silentLog: Log = () => {};
