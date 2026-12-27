import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { ApiError, useApi } from "./api.js";
import { Icon } from "./icons.js";
import { Modal, useUi } from "./ui.js";

/** FR-UI-8: the server checks the calendar again under the video lock. */
export function DeleteVideo({
  video,
  detail = false,
}: {
  video: { id: string; title: string };
  detail?: boolean;
}) {
  const api = useApi();
  const client = useQueryClient();
  const navigate = useNavigate();
  const { toast, confirm } = useUi();
  const remove = useMutation({
    mutationFn: async () => {
      try {
        await api.deleteVideo(video.id);
      } catch (error) {
        if (!(error instanceof ApiError && error.status === 404)) throw error;
      }
    },
    onSuccess: async () => {
      if (detail) await navigate({ to: "/videos", search: {}, replace: true });
      client.removeQueries({ queryKey: ["video", video.id] });
      void client.invalidateQueries();
      toast({ text: "Video deleted." });
    },
  });
  async function ask() {
    if (
      await confirm({
        title: `Delete “${video.title}”?`,
        body: "This stops work on the video and deletes its steps, comments, notifications and files. Shared files and library items stay. This cannot be undone.",
        danger: true,
        confirm: "Delete video",
      })
    )
      remove.mutate();
  }
  const blocked =
    remove.error instanceof ApiError && remove.error.status === 409;
  return (
    <>
      <button
        type="button"
        className={
          detail
            ? "btn danger delete-video"
            : "btn ghost sm icon-only delete-video"
        }
        title={detail ? undefined : "Delete video"}
        aria-label={detail ? undefined : `Delete “${video.title}”`}
        disabled={remove.isPending}
        onClick={() => void ask()}
      >
        <Icon name="trash" />
        {detail && "Delete this video"}
      </button>
      {remove.error && (
        <Modal
          label="Could not delete video"
          className="confirm"
          light
          onClose={remove.reset}
        >
          <div className="modal-body">
            <div>
              <h2>Could not delete video</h2>
              <p>{remove.error.message}</p>
            </div>
          </div>
          <div className="modal-foot">
            <button
              type="button"
              data-autofocus
              className="btn"
              onClick={() => remove.reset()}
            >
              Close
            </button>
            {blocked && (
              <Link
                className="btn primary"
                to="/calendar"
                search={{ video: video.id }}
              >
                Open calendar
              </Link>
            )}
          </div>
        </Modal>
      )}
    </>
  );
}
