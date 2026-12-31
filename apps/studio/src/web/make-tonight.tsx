import { useHostWords } from "./host.js";
import type { Video, VideoDetail } from "@media/schema";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId, useState, type FormEvent } from "react";
import { useApi } from "./api.js";
import { timeOf } from "./calendar-week.js";
import { Problems } from "./channel-form.js";
import { Icon } from "./icons.js";
import { useNow } from "./live.js";
import { keepHour, lastHour, nextAt, startsWhen } from "./start-hour.js";
import { Modal, Segmented, useUi } from "./ui.js";

// "Make tonight" (PRD FR-PL-12): a video starts now or at an hour, and what
// can be done with one that waits for its hour.

/** What a change of a video's start changes on the pages. */
function useStartRefresh() {
  const queryClient = useQueryClient();
  return () =>
    Promise.all(
      ["video", "videos", "topics", "status", "events"].map((key) =>
        queryClient.invalidateQueries({ queryKey: [key] }),
      ),
    );
}

/** `at` is what the page says and what is sent; undefined while there is no hour. */
function useHour(initial: () => string) {
  const [time, setTime] = useState(initial);
  const at = nextAt(time, new Date(useNow()));
  return { time, setTime, at };
}

export function useStartChoice() {
  const [tonight, setTonight] = useState(false);
  const hour = useHour(lastHour);
  return {
    ...hour,
    tonight,
    setTonight,
    /** The instant to send: undefined is now. */
    startAt: tonight ? hour.at?.toISOString() : undefined,
    /** Without an hour there is nothing to send. */
    ready: !tonight || hour.at !== undefined,
    /** The next choice begins with this hour. */
    used: () => {
      if (tonight) keepHour(hour.time);
    },
  };
}
export type StartChoice = ReturnType<typeof useStartChoice>;

function HourField({ time, setTime, at }: ReturnType<typeof useHour>) {
  return (
    <label className="start-hour">
      <span className="sr-only">Hour</span>
      <input
        className="input"
        type="time"
        name="startHour"
        required
        value={time}
        onChange={(e) => setTime(e.target.value)}
      />
      <b aria-live="polite">
        {at ? `Starts ${startsWhen(at, new Date())}` : "Choose an hour"}
      </b>
    </label>
  );
}

function Reminder() {
  const { plugIn } = useHostWords();
  return (
    plugIn && (
      <p className="start-mac">
        <Icon name="bolt" size={13} />
        {plugIn}
      </p>
    )
  );
}

/** "Start now" or "Make tonight", and what then happens. */
export function StartFields({ choice }: { choice: StartChoice }) {
  const { tonight, setTonight } = choice;
  return (
    <div className="field start-choice">
      <span>When</span>
      <Segmented
        label="When"
        value={tonight ? "tonight" : "now"}
        options={[
          ["now", "Start now"],
          ["tonight", "Make tonight"],
        ]}
        onChange={(to) => setTonight(to === "tonight")}
      />
      {tonight && <HourField {...choice} />}
      <small>
        {tonight
          ? "It is made without stops. Only the finished video waits for you."
          : "The research starts at once. Then each step waits for your review, unless its mode is auto."}
      </small>
      {tonight && <Reminder />}
    </div>
  );
}

/** What the message says once the video is there. */
export const startedText = (video: Video) =>
  video.startAt
    ? `Set: it starts ${startsWhen(new Date(video.startAt), new Date())}.`
    : "Started: research is queued.";

type Waiting = Pick<Video, "id" | "title"> & { startAt: string | null };

export function useStartActions(video: Waiting, onDone?: () => void) {
  const api = useApi();
  const queryClient = useQueryClient();
  const refresh = useStartRefresh();
  const { toast, confirm } = useUi();
  const change = useMutation({
    mutationFn: ({ run }: { run: () => Promise<VideoDetail>; said: string }) =>
      run(),
    onSuccess: (updated, { said }) => {
      queryClient.setQueryData(["video", video.id], updated);
      toast({ text: said, detail: video.title });
      onDone?.();
    },
    onError: (error) =>
      toast({
        kind: "error",
        text: "That did not work",
        detail: error.message,
      }),
    // Also after a refusal: it has maybe started meanwhile.
    onSettled: refresh,
  });
  return {
    pending: change.isPending,
    now: () =>
      change.mutate({
        run: () => api.startVideo(video.id),
        said: "The video starts now",
      }),
    move: (at: Date) =>
      change.mutate({
        run: () => api.moveStart(video.id, at.toISOString()),
        said: `It starts ${startsWhen(at, new Date())}`,
      }),
    discard: async () => {
      const yes = await confirm({
        title: "Discard this video?",
        body: "Nothing was made yet. It will not start.",
        confirm: "Discard it",
        danger: true,
      });
      if (yes)
        change.mutate({
          run: () => api.discardVideo(video.id),
          said: "Video discarded",
        });
    },
  };
}

/** `all`: from a list, where the other two ways are not beside it. */
export function HourDialog({
  video,
  all = false,
  onClose,
}: {
  video: Waiting;
  all?: boolean;
  onClose: () => void;
}) {
  const id = useId();
  const hour = useHour(() => timeOf(new Date(video.startAt!)));
  const { pending, now, move, discard } = useStartActions(video, onClose);
  return (
    <Modal labelledBy={id} className="hour-dialog" onClose={onClose}>
      <form
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          if (hour.at) move(hour.at);
        }}
      >
        <div className="modal-body">
          <h2 id={id}>Change the hour</h2>
          <p className="muted">{video.title}</p>
          <HourField {...hour} />
          <Reminder />
        </div>
        <div className="modal-foot">
          {all && (
            <>
              <button
                type="button"
                className="btn ghost danger"
                disabled={pending}
                onClick={() => void discard()}
              >
                Discard
              </button>
              <button
                type="button"
                className="btn"
                disabled={pending}
                onClick={now}
              >
                Start now
              </button>
            </>
          )}
          <button type="button" className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            className="btn primary"
            disabled={pending || !hour.at}
          >
            Save
          </button>
        </div>
      </form>
    </Modal>
  );
}

/** Beside the hour in a list: the hour, Start now and Discard, in one dialog. */
export function ChangeStart({ video }: { video: Waiting }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className="btn sm change-start"
        aria-label={`Change the start of ${video.title}`}
        onClick={() => setOpen(true)}
      >
        Change
      </button>
      {open && <HourDialog all video={video} onClose={() => setOpen(false)} />}
    </>
  );
}

/** At the foot of the video's page, where its gates are later. */
export function WaitingBar({ video }: { video: Waiting }) {
  const [changing, setChanging] = useState(false);
  const { pending, now, discard } = useStartActions(video);
  const at = startsWhen(new Date(video.startAt!), new Date(useNow()));
  return (
    <>
      <div className="gatebar">
        <div className="gate-note">
          <p>
            <Icon name="clock" size={14} />
            <span>
              <b>It starts {at}.</b> It is made without stops. Only the finished
              video waits for you.
            </span>
          </p>
        </div>
        <div className="gate-acts">
          <button
            type="button"
            className="btn ghost danger"
            disabled={pending}
            onClick={() => void discard()}
          >
            Discard
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => setChanging(true)}
          >
            Change the hour
          </button>
          <button
            type="button"
            className="btn"
            disabled={pending}
            onClick={now}
          >
            Start now
          </button>
        </div>
      </div>
      {changing && (
        <HourDialog video={video} onClose={() => setChanging(false)} />
      )}
    </>
  );
}

/** From a topic of the trends: the same choice, for a video whose subject is known. */
export function MakeVideo({
  title,
  onMake,
  onClose,
}: {
  title: string;
  /** Creates the video; the dialog closes once it is there. */
  onMake: (startAt: string | undefined) => Promise<unknown>;
  onClose: () => void;
}) {
  const id = useId();
  const choice = useStartChoice();
  const make = useMutation({
    mutationFn: () => onMake(choice.startAt),
    onSuccess: () => {
      choice.used();
      onClose();
    },
  });
  return (
    <Modal labelledBy={id} className="hour-dialog" onClose={onClose}>
      <form
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          if (choice.ready) make.mutate();
        }}
      >
        <div className="modal-body">
          <h2 id={id}>Make a video</h2>
          <p className="muted">{title}</p>
          <StartFields choice={choice} />
          <Problems error={make.error} />
        </div>
        <div className="modal-foot">
          <button type="button" className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            className="btn primary"
            data-autofocus
            disabled={make.isPending || !choice.ready}
          >
            {choice.tonight ? "Make it tonight" : "Start video"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
