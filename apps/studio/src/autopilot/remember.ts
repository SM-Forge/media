/** What a pure function said of a text, for the last few thousand texts. */
export function remember<T>(
  of: (text: string) => T,
  most = 5_000,
): (text: string) => T {
  const known = new Map<string, T>();
  return (text) => {
    const before = known.get(text);
    if (before !== undefined) return before;
    // All at once: it is only there to save the time of one look after another.
    if (known.size >= most) known.clear();
    const its = of(text);
    known.set(text, its);
    return its;
  };
}
