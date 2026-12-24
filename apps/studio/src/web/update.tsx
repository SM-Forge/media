import { lazy, useEffect, type ComponentType } from "react";
import { useUi } from "./ui.js";

// A tab stays open while the Studio is updated (#195). The files it has not
// loaded yet have the old build's names, and are gone.

/** In an object, so a test can take its place. */
export const page = { reload: () => window.location.reload() };

/** Whether the Studio now serves another build than the one this tab runs. */
export async function isUpdated(): Promise<boolean> {
  const mine = document
    .querySelector('script[type="module"][src^="/assets/"]')
    ?.getAttribute("src");
  if (!mine) return false;
  try {
    const answer = await fetch("/", { cache: "no-store" });
    return answer.ok && !(await answer.text()).includes(mine);
  } catch {
    // It does not answer: nothing newer to load.
    return false;
  }
}

/** Whether something half-written is open: a dialog, or a text begun. */
const isWriting = () =>
  document.querySelector('dialog[open], [role="dialog"]') !== null ||
  [...document.querySelectorAll("textarea")].some((box) => box.value !== "");

function ReloadNote() {
  return (
    <p className="muted" role="status">
      The Studio was updated. Save your changes, then{" "}
      <button type="button" className="btn sm" onClick={page.reload}>
        Reload
      </button>
    </p>
  );
}

/**
 * A part of the app that loads when it is first shown. When an update took its
 * file away, the page reloads at the same address, or only asks for it where
 * the owner may have unsaved changes (`keep`).
 */
export function lazyPart<P extends object>(
  load: () => Promise<ComponentType<P>>,
  { keep = false } = {},
) {
  return lazy(async (): Promise<{ default: ComponentType<P> }> => {
    try {
      return { default: await load() };
    } catch (error) {
      if (!(await isUpdated())) throw error;
      if (keep || isWriting()) return { default: ReloadNote };
      page.reload();
      // Shows as loading until the browser has left the page.
      return new Promise(() => undefined);
    }
  });
}

/** Tells the owner who comes back to a tab that a newer Studio is there. */
export function useUpdateNotice() {
  const { toast } = useUi();
  useEffect(() => {
    const look = async () => {
      if (document.visibilityState !== "visible" || !(await isUpdated()))
        return;
      toast({
        text: "The Studio was updated",
        detail: "Save what you are writing, then reload",
        action: { label: "Reload", run: page.reload },
      });
    };
    const onLook = () => void look();
    document.addEventListener("visibilitychange", onLook);
    return () => document.removeEventListener("visibilitychange", onLook);
  }, [toast]);
}
