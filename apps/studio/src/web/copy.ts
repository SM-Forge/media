import { useState } from "react";

/**
 * Puts a text in the clipboard. Over plain http, as on a phone in the same
 * private network, a browser has no `navigator.clipboard`: then a hidden field
 * is selected and copied, which works during a click.
 */
export async function copyText(text: string): Promise<boolean> {
  // The types say it is always there.
  const clipboard = navigator.clipboard as Clipboard | undefined;
  if (clipboard)
    return clipboard.writeText(text).then(
      () => true,
      () => false,
    );
  const before = document.activeElement;
  const field = document.createElement("textarea");
  field.value = text;
  field.readOnly = true;
  // 16px: an iPhone zooms into a smaller field.
  field.style.cssText = "position:fixed;top:0;opacity:0;font-size:16px";
  document.body.append(field);
  field.focus({ preventScroll: true });
  field.setSelectionRange(0, text.length);
  try {
    return document.execCommand("copy");
  } finally {
    field.remove();
    if (before instanceof HTMLElement) before.focus({ preventScroll: true });
  }
}

/** For a Copy button: what it says once the text is, or is not, copied. */
export function useCopy(text: string) {
  const [done, setDone] = useState<boolean>();
  return {
    copied: done === true,
    failed: done === false,
    copy: () => void copyText(text).then(setDone),
  };
}
