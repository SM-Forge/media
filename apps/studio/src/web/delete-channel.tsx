import type { Channel, ChannelDeletionPlan } from "@media/schema";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useId, useState } from "react";
import { useApi } from "./api.js";
import { isGone } from "./channel-gone.js";
import { Icon } from "./icons.js";
import { Sheet } from "./sheet.js";
import { QueryState } from "./status.js";
import { size } from "./storage-parts.js";
import { EmptyState, PageHead, useUi } from "./ui.js";
import { forgetChannel } from "./video-filter.js";

// Deleting a channel with all that is in it (V12-93, PRD FR-CH-6).

const some = (n: number, one: string, many = `${one}s`) =>
  `${n} ${n === 1 ? one : many}`;

export function DeleteChannel({
  channel,
  again = false,
}: {
  channel: Channel;
  /** Its deletion has begun already. */
  again?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className="btn danger"
        onClick={() => setOpen(true)}
      >
        {again ? "Go on with the deletion" : "Delete"}
      </button>
      {open && (
        <DeleteSheet
          channel={channel}
          again={again}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

function DeleteSheet({
  channel: { id, name },
  again,
  onClose,
}: {
  channel: Channel;
  again: boolean;
  onClose: () => void;
}) {
  const api = useApi();
  const client = useQueryClient();
  const navigate = useNavigate();
  const { toast } = useUi();
  const form = useId();
  const [typed, setTyped] = useState("");
  const [voiceIds, setVoiceIds] = useState<string[]>([]);
  const plan = useQuery({
    queryKey: ["channel-deletion", id],
    queryFn: () => api.channelDeletion(id),
    // What the owner agrees to is what is there now.
    gcTime: 0,
  });
  const remove = useMutation({
    mutationFn: () => api.deleteChannel(id, { name: typed, voiceIds }),
    onSuccess: () => done(),
    onError: (error) => {
      // Asked twice, or in another tab: the other one was first.
      if (isGone(error)) return done();
      // It may have begun: the page then says so.
      void client.invalidateQueries();
    },
  });
  const done = async () => {
    forgetChannel(id);
    // What was typed in the channel's page is of no use any more.
    await navigate({ to: "/channels", replace: true, ignoreBlocker: true });
    client.removeQueries({ queryKey: ["channel", id] });
    void client.invalidateQueries();
    toast({ text: `${name} is deleted.` });
  };
  const ready = plan.data && typed.trim() === name.trim();
  return (
    <Sheet
      title={`Delete ${name}?`}
      className="delete-channel"
      light={false}
      onClose={onClose}
      actions={
        <>
          <button type="button" className="btn" onClick={onClose}>
            {remove.isPending ? "Close" : "Cancel"}
          </button>
          <button
            type="submit"
            form={form}
            className="btn danger"
            disabled={!ready || remove.isPending}
          >
            {remove.isPending ? "Deleting…" : "Delete the channel"}
          </button>
        </>
      }
    >
      <QueryState
        pending={plan.isPending}
        error={plan.error}
        retry={plan.refetch}
      />
      {plan.data && (
        <form
          id={form}
          onSubmit={(e) => {
            e.preventDefault();
            if (ready && !remove.isPending) remove.mutate();
          }}
        >
          <section className="keep-first">
            <h3>Export it first</h3>
            <p>
              The archive has its settings, its look, its STYLE.md and its
              library items, not its videos. With it, you can bring the channel
              back.
            </p>
            <a className="btn" href={api.exportUrl(id)} download>
              <Icon name="download" size={13} />
              Export the channel
            </a>
          </section>
          <Goes plan={plan.data} again={again} />
          <section>
            <h3>What stays</h3>
            <ul>
              {plan.data.posted > 0 && (
                <li>
                  What you posted stays online on the platforms. Delete it there
                  if you want it gone.
                </li>
              )}
              <li>The library of all channels, and files other things use.</li>
              {plan.data.voices.length > 0 && (
                <li>
                  {plan.data.voices.length === 1
                    ? "This voice"
                    : "These voices"}
                  , which no other channel uses. A recorded voice cannot be made
                  again. Tick one to delete it too, with its recordings:
                </li>
              )}
            </ul>
            {plan.data.voices.map((v) => (
              <label key={v.id} className="inline voice-too">
                <input
                  type="checkbox"
                  name={`voice-${v.id}`}
                  checked={voiceIds.includes(v.id)}
                  disabled={remove.isPending}
                  onChange={(e) =>
                    setVoiceIds((was) =>
                      e.target.checked
                        ? [...was, v.id]
                        : was.filter((x) => x !== v.id),
                    )
                  }
                />
                Delete the voice “{v.name}” too
              </label>
            ))}
          </section>
          <label className="field">
            <span>Type the name of the channel to confirm: {name}</span>
            <input
              name="confirm-name"
              value={typed}
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              disabled={remove.isPending}
              onChange={(e) => setTyped(e.target.value)}
            />
          </label>
          {remove.isPending && (
            <p role="status">
              This can take a minute with many videos. It goes on if you close
              this page.
            </p>
          )}
          {remove.error && (
            <p role="alert" className="error">
              {remove.error.message}
            </p>
          )}
        </form>
      )}
    </Sheet>
  );
}

function Goes({ plan, again }: { plan: ChannelDeletionPlan; again: boolean }) {
  const { videos, making, planned, keptFilms, references, recordings } = plan;
  return (
    <section>
      <h3>{again ? "What is left to delete" : "What is deleted"}</h3>
      <ul>
        <li>
          <b>{some(videos, "video")}</b>
          {making > 0 &&
            `, ${making === 1 ? "one of them" : `${making} of them`} still being made: the work stops`}
        </li>
        {planned > 0 && (
          <li>
            <b>{some(planned, "planned post")}</b> in the calendar
          </li>
        )}
        {keptFilms > 0 && (
          <li>
            <b>{some(keptFilms, "film")}</b> you chose to keep
          </li>
        )}
        {references > 0 && <li>{some(references, "reference video")}</li>}
        {plan.libraryItems > 0 && (
          <li>{some(plan.libraryItems, "library item")} of its own</li>
        )}
        {recordings > 0 && (
          <li>
            <b>{some(recordings, "recording")} of a voice</b> not saved in
            Voices. It cannot be made again: save the voice first to keep it.
          </li>
        )}
        <li>
          Its account connections and channel picture. Posts already online stay
          online.
        </li>
        <li>Its topics, its avatars, its settings and its activity</li>
        <li>
          <b>{some(plan.files, "file")}</b>
          {plan.bytes > 0 && `, which gives ${size(plan.bytes)} back`}
        </li>
      </ul>
      <p>This cannot be undone.</p>
    </section>
  );
}

/** Instead of a channel's page once its deletion has begun: it is not whole any more. */
export function HalfDeleted({ channel }: { channel: Channel }) {
  return (
    <section>
      <PageHead title={channel.name} note="(being deleted)" />
      <EmptyState
        icon="trash"
        title="This channel is being deleted."
        action={<DeleteChannel channel={channel} again />}
      >
        Some of its videos and files may be gone already, and nothing new starts
        for it. If the deletion stopped, go on with it here.
      </EmptyState>
    </section>
  );
}
