import type { Notifications, NotificationsRead } from "@media/schema";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useApi } from "./api.js";
import { EventList } from "./events.js";
import { Icon } from "./icons.js";
import { useNotifications } from "./live.js";
import { Modal, useUi } from "./ui.js";

/** PRD FR-NT-2: the bell of the top bar, and the centre it opens. */
export function NotificationBell() {
  const api = useApi();
  const queryClient = useQueryClient();
  const { toast } = useUi();
  const [open, setOpen] = useState(false);
  const { data, error } = useNotifications();
  const show = async ({ unread, events }: Notifications) => {
    // An answer still on its way is older than this one.
    await queryClient.cancelQueries({ queryKey: ["notifications"] });
    queryClient.setQueryData(["notifications"], { unread, events });
  };
  const read = useMutation({
    mutationFn: (which: NotificationsRead) => api.readNotifications(which),
    onSuccess: show,
  });
  const restore = useMutation({
    mutationFn: (clearedAt: string) => api.restoreNotifications(clearedAt),
    onSuccess: show,
    onError: (e) =>
      toast({
        kind: "error",
        text: "The notifications did not come back",
        detail: e.message,
      }),
  });
  const clear = useMutation({
    mutationFn: (upTo: number) => api.clearNotifications(upTo),
    onSuccess: async (now) => {
      await show(now);
      setOpen(false);
      toast({
        text: "Notifications cleared",
        detail: "What waits for you is still in the Inbox.",
        action: { label: "Undo", run: () => restore.mutate(now.clearedAt) },
      });
    },
    onError: (e) =>
      toast({
        kind: "error",
        text: "The notifications were not cleared",
        detail: e.message,
      }),
  });
  const unread = data?.unread ?? 0;
  const newest = data?.events[0];
  return (
    <>
      <button
        type="button"
        className="btn ghost sm icon-only bell"
        aria-label={
          unread > 0 ? `Notifications, ${unread} unread` : "Notifications"
        }
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
      >
        <Icon name="bell" />
        {unread > 0 && (
          <span className="count" aria-hidden="true">
            {unread > 9 ? "9+" : unread}
          </span>
        )}
      </button>
      {open && (
        <Modal
          labelledBy="notifications"
          className="notifications"
          popover
          light
          onClose={() => setOpen(false)}
        >
          <div className="card-head">
            <h2 id="notifications">Notifications</h2>
            <div className="actions">
              {unread > 0 && newest && (
                <button
                  type="button"
                  className="btn ghost sm"
                  disabled={read.isPending}
                  onClick={() => read.mutate({ upTo: newest.id })}
                >
                  Mark all read
                </button>
              )}
              {newest && (
                <button
                  type="button"
                  className="btn ghost sm"
                  disabled={clear.isPending}
                  onClick={() => clear.mutate(newest.id)}
                >
                  Clear all
                </button>
              )}
              <button
                type="button"
                className="btn ghost sm icon-only"
                aria-label="Close the notifications"
                onClick={() => setOpen(false)}
              >
                <Icon name="x" size={13} />
              </button>
            </div>
          </div>
          {error && !data && (
            <p className="card-note" role="alert">
              The notifications could not be loaded.
            </p>
          )}
          {data?.events.length === 0 && (
            <p className="card-note">
              Nothing new. A step that waits for you, a failure, a usage limit,
              a finished video or a post that is due shows up here.
            </p>
          )}
          <EventList
            events={data?.events ?? []}
            unread
            onOpen={(e) => {
              if (!e.read) read.mutate({ id: e.id });
              setOpen(false);
            }}
          />
        </Modal>
      )}
    </>
  );
}
