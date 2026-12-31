import type { StorageFreed, VideoDetail } from "@media/schema";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useApi } from "./api.js";
import { Icon } from "./icons.js";
import { useIsSample } from "./sample.js";
import { useUi } from "./ui.js";

// What the storage page and a video's page share (V12-94).

/** `1.24 GB`, `310 MB`. */
export function size(bytes: number): string {
  if (bytes >= 1e9) return `${Number((bytes / 1e9).toFixed(2))} GB`;
  if (bytes >= 1e6) return `${Math.round(bytes / 1e6)} MB`;
  return `${Math.ceil(bytes / 1e3)} KB`;
}

const dayFormat = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
});
/** `12 Feb`: nothing that expires lasts a year. */
export const expiryDay = (iso: string) => dayFormat.format(new Date(iso));

const reason = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/** Asks with what goes and how much comes back, then deletes the files; the videos stay. */
export function useFreeFiles(onDone?: () => void) {
  const api = useApi();
  const client = useQueryClient();
  const { confirm, toast } = useUi();
  const free = useMutation({
    mutationFn: async ({ ids, what }: { ids: string[]; what: string }) => {
      const { bytes, sharedBytes }: StorageFreed = await api.checkFree(ids);
      if (bytes === 0) {
        toast({ text: "Nothing to delete: other things use these files." });
        return;
      }
      const agreed = await confirm({
        title: `Delete the files of ${what}?`,
        body: [
          `This deletes the film, the cover, the pictures, the voice and the sounds, and gives ${size(bytes)} back. The texts stay.`,
          sharedBytes > 0 &&
            `${size(sharedBytes)} stay, because something else uses those files.`,
          "This cannot be undone.",
        ]
          .filter(Boolean)
          .join(" "),
        danger: true,
        confirm: "Delete the files",
      });
      if (!agreed) return;
      const freed = await api.freeFiles(ids);
      toast({ text: `${size(freed.bytes)} freed.` });
      onDone?.();
    },
    onError: (error) =>
      toast({
        kind: "error",
        text: "Nothing was deleted",
        detail: reason(error),
      }),
    onSettled: () => void client.invalidateQueries(),
  });
  return {
    pending: free.isPending,
    ask: (ids: string[], what: string) => free.mutate({ ids, what }),
  };
}

/** Keeps a film past its days, or lets it go. */
export function useKeepFilm() {
  const api = useApi();
  const client = useQueryClient();
  const { toast } = useUi();
  const keep = useMutation({
    mutationFn: ({ id, on }: { id: string; on: boolean }) =>
      api.keepFilm(id, on),
    onSuccess: ({ film }) =>
      toast({
        text: film?.expiresAt
          ? `The film is not kept any more. It is deleted on ${expiryDay(film.expiresAt)}.`
          : "The film is kept until you let it go.",
      }),
    onError: (error) =>
      toast({
        kind: "error",
        text: "The film did not change",
        detail: reason(error),
      }),
    // Its old address does not work any more either.
    onSettled: () => void client.invalidateQueries(),
  });
  return {
    pending: keep.isPending,
    set: (id: string, on: boolean) => keep.mutate({ id, on }),
  };
}

/** What is stored of a finished or discarded video; undefined for the others. */
export function useVideoFiles(video: VideoDetail) {
  const api = useApi();
  const sample = useIsSample(video.channelId);
  return useQuery({
    queryKey: ["video-files", video.id],
    queryFn: () => api.videoFiles(video.id),
    enabled: video.status !== "in_progress" && !sample,
  }).data;
}

/** Above the step of a video whose files are gone: what is left of it. */
export function FilesGone({ video }: { video: VideoDetail }) {
  if (!useVideoFiles(video)?.gone) return null;
  return (
    <div className="note files-gone" role="note">
      <Icon name="info" size={15} />
      <p>
        <b>The files of this video are deleted.</b>{" "}
        {video.status === "done"
          ? "You can still read and copy its texts: the script, the storyboard and the texts to post. The film cannot be played, downloaded or planned any more. To have it again, make a new video on the same topic."
          : "You can still read its texts. What it showed and said cannot be played any more."}
      </p>
    </div>
  );
}

/** In the details of a video: its space, and what can be done about it. */
export function FilesSection({ video }: { video: VideoDetail }) {
  const files = useVideoFiles(video);
  const free = useFreeFiles();
  const keep = useKeepFilm();
  if (!files) return null;
  const { film, bytes } = files;
  return (
    <section className="files-section">
      <h3>Files</h3>
      <p>
        {bytes === 0 ? "Nothing stored" : `${size(bytes)} stored`}
        {film &&
          (film.kept
            ? ". You keep the film."
            : film.expiresAt &&
              `. The film is deleted on ${expiryDay(film.expiresAt)}.`)}
      </p>
      <p className="files-actions">
        {film && (
          <button
            type="button"
            className="btn sm"
            disabled={keep.pending}
            onClick={() => keep.set(video.id, !film.kept)}
          >
            {film.kept ? "Stop keeping the film" : "Keep the film"}
          </button>
        )}
        {bytes > 0 && !film?.kept && (
          <button
            type="button"
            className="btn sm danger"
            disabled={free.pending}
            onClick={() => free.ask([video.id], `“${video.title}”`)}
          >
            Delete the files
          </button>
        )}
      </p>
      <Link to="/settings/storage">All the storage</Link>
    </section>
  );
}
