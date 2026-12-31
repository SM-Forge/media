import {
  ThumbnailInput,
  ThumbnailOutput,
  type Channel,
  type Step,
  type StepKind,
  type ThumbnailAction,
  type VideoDetail,
} from "@media/schema";
import { useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Problems } from "./channel-form.js";
import { rejectedAt } from "./details.js";
import { pretty } from "./editors.js";
import { Bar, Reject } from "./gate-bar.js";
import {
  failedNote,
  said,
  useGate,
  useRetry,
  useThumbnailGate,
} from "./gate.js";
import { Icon, type IconName } from "./icons.js";
import { useKeys } from "./keys.js";
import { stepState } from "./labels.js";
import { explain, Making } from "./making.js";
import { usePhone } from "./phone.js";
import {
  BackSheet,
  earlier,
  PhoneGate,
  PhoneIdle,
  Row,
} from "./phone-video.js";
import { Sheet } from "./sheet.js";
import {
  LargeOptions,
  PhoneGrid,
  sameWords,
  Segmented,
  ThumbnailNote,
  trimmed,
  WordsForm,
  type PlaceName,
  type Words,
} from "./thumbnail-parts.js";
import { LiveThumbnail } from "./thumbnail-live.js";
import { postedNote, useThumbnailOpen } from "./thumbnail-open.js";
import { scriptSince } from "./thumbnail-video.js";
import { useUi } from "./ui.js";

// The page of the thumbnail step (V12-101): three options to choose from, their
// words to change, and others to ask for. The other steps are review.tsx's
// `Stage`; the pieces of this one, thumbnail-parts.tsx.

const taskOf = (step: Step) =>
  ThumbnailInput.shape.task.safeParse(
    (step.input as { task?: unknown } | null)?.task,
  ).data;

type Doing = "change" | "again" | "reject" | "back" | null;

export function ThumbnailStage({
  video,
  step,
  latest,
  channel,
  auto,
  sample,
  onDone,
  onApproved,
  onShow,
  onVoice,
}: {
  video: VideoDetail;
  step: Step;
  latest: Step;
  channel: Channel | undefined;
  auto: boolean;
  /** Of the sample workspace: to look at, with nothing to run. */
  sample: boolean;
  /** After an action the page follows the video again. */
  onDone: () => void;
  /** Instead of `onDone`, on a phone, once an option is approved. */
  onApproved: (title: string) => void;
  onShow: (kind: StepKind) => void;
  onVoice: (() => void) | undefined;
}) {
  const { toast } = useUi();
  const phone = usePhone();
  const [doing, setDoing] = useState<Doing>(null);
  const [grid, setGrid] = useState(false);
  const [cuts, setCuts] = useState(false);
  const [place, setPlace] = useState<PlaceName>("profile");
  // Until the owner picks one, the chosen one: it may arrive while this is open.
  const [picked, setPicked] = useState<number | null>(null);
  const [typed, setTyped] = useState<Readonly<Record<number, Words>>>({});
  const field = useRef<HTMLTextAreaElement>(null);

  const output = ThumbnailOutput.safeParse(step.output).data;
  const options = output?.type === "options" ? output : null;
  const old = step.id !== latest.id;
  const { open, posted } = useThumbnailOpen(video, sample);
  /** Finished: another one makes the pack again, and nothing else. */
  const done = video.status === "done";
  const atGate = open && !old && step.status === "waiting_owner";
  const approved = step.status === "approved";
  const stale = open && !old && step.status === "stale" && options !== null;
  const changeable = atGate || (open && !old && approved);
  const failed = open && !old && step.status === "failed";

  const selected = picked ?? options?.choice.option ?? 0;
  const number = selected + 1;
  const words = (options?.options ?? []).map((o, i) => typed[i] ?? o.words);
  const mine = words[selected];
  const changed =
    options !== null && !sameWords(mine!, options.options[selected]!.words);
  const empty = mine?.some((w) => !w.trim()) ?? false;
  /** The video goes out with exactly what is on screen. */
  const inUse =
    approved && !changed && (!options || selected === options.choice.option);

  const back = () => onShow("thumbnail");
  const chose = (title: string) => {
    setDoing(null);
    if (atGate && phone) return onApproved(title);
    toast({ text: title });
    if (atGate) onDone();
    else back();
  };
  const gate = useGate(video, step, (action) => {
    if (action.action === "approve") return chose(isThumbnail(number));
    setDoing(null);
    toast({ text: said(step, action) });
    if (action.action === "reject") onDone();
    else back();
  });
  const ask = useThumbnailGate(video, step, (action) => {
    if (action.action === "choose") return chose(isThumbnail(number));
    setDoing(null);
    toast({ text: saidOf(action, latest.version + 1) });
    back();
  });
  const busy = gate.isPending || ask.isPending;
  const error = ask.error ?? gate.error;

  const start = (what: Doing) => {
    gate.reset();
    ask.reset();
    setDoing(what);
  };
  const stop = () => start(null);
  const choose = () => ask.mutate({ action: "choose", option: selected });
  const approve = () => {
    if (busy || empty || !options) return;
    if (changed)
      ask.mutate({
        action: "words",
        option: selected,
        words: trimmed(mine!),
        approve: true,
      });
    // What the agent chose, as it is: an approval like any other.
    else if (atGate && selected === options.choice.option)
      gate.mutate({ action: "approve" });
    else choose();
  };
  const toWords = () => {
    setDoing(null);
    // After a sheet has given the focus back.
    setTimeout(() => {
      field.current?.scrollIntoView({ block: "center" });
      field.current?.focus();
    });
  };
  const pick = (option: number) =>
    options ? () => setPicked(option) : undefined;
  useKeys(
    doing
      ? {}
      : {
          "mod+enter": atGate || (changeable && !inUse) ? approve : undefined,
          r: changeable ? () => start("again") : undefined,
          e: changeable && options ? toWords : undefined,
          "1": pick(0),
          "2": pick(1),
          "3": pick(2),
        },
  );

  const change = changeable ? () => start("change") : undefined;
  const again = (
    <button type="button" className="btn" onClick={() => start("again")}>
      Make it again
      <kbd>R</kbd>
    </button>
  );
  const main = (label: string, onClick: () => void, icon?: IconName) => (
    <button
      type="button"
      className="btn primary"
      disabled={busy || empty}
      onClick={onClick}
    >
      {icon && <Icon name={icon} size={phone ? 17 : 13} />}
      {label}
      {atGate && !phone && <kbd>⌘↵</kbd>}
    </button>
  );

  /** One bar for both: a phone keeps the rest behind "Change…". */
  const bar = (
    icon: IconName,
    note: string,
    buttons: ReactNode,
    rest?: ReactNode,
  ) =>
    phone ? (
      <PhoneGate icon={icon} note={note} error={error} onChange={change}>
        {buttons}
      </PhoneGate>
    ) : (
      <Bar
        icon={icon}
        note={note}
        // The question before a rejection shows its own.
        error={doing === "reject" ? null : error}
      >
        {rest}
        {buttons}
      </Bar>
    );

  let foot: ReactNode = null;
  if (old)
    foot = bar(
      "history",
      posted.length > 0
        ? postedNote(posted)
        : `An older version. The latest is v${latest.version}.`,
      open && options
        ? main(`Use option ${number} of v${step.version}`, choose)
        : null,
    );
  else if (sample && stepState(video, step) === "waiting_owner")
    foot = bar(
      "info",
      "A sample: in your own videos you choose one here, change its words, or ask for others.",
      null,
    );
  else if (doing === "again" && !phone)
    foot = (
      <AgainBar
        option={options ? number : null}
        pending={busy}
        error={error}
        onSend={(comment, variants) =>
          ask.mutate({
            action: "others",
            comment,
            variantsOf: variants ? selected : null,
          })
        }
        onCancel={stop}
      />
    );
  else if (atGate) {
    let note = "Your turn: choose one, then decide.";
    if (auto)
      note = "It waits for you: its mode changed after it stopped here.";
    else if (!phone)
      note += " The film goes on meanwhile; the post texts wait for this.";
    foot = bar(
      "hand",
      note,
      main(
        `Approve option ${number}${changed ? " with your words" : ""}`,
        approve,
      ),
      <>
        <button
          type="button"
          className="btn ghost danger"
          onClick={() => start("reject")}
        >
          Reject
        </button>
        {again}
      </>,
    );
  } else if (failed)
    foot = (
      <FailedBar
        video={video}
        step={step}
        pending={busy}
        error={error}
        onTitleCard={() => ask.mutate({ action: "title_card" })}
      />
    );
  // The Studio decides, not the owner: it stays or is made again by itself.
  else if (stale)
    foot = bar(
      "alert",
      "Out of date. It is checked once the earlier steps are approved.",
      null,
    );
  else if (changeable)
    foot = inUse
      ? bar(
          "check",
          inUseNote(done, phone),
          <button
            type="button"
            className={phone ? "btn primary" : "btn"}
            onClick={() => onShow("publish_pack")}
          >
            Open the publish pack
          </button>,
          again,
        )
      : bar(
          "check",
          `Option ${number}${changed ? " with your words" : ""} is not in use yet.${done ? " With it the pack updates without another approval. The texts and film stay the same." : ""}`,
          main(`Use option ${number}`, approve),
          again,
        );
  else if (posted.length > 0) foot = bar("check", postedNote(posted), null);
  else if (phone)
    foot = <PhoneIdle video={video} kind="thumbnail" step={step} auto={auto} />;
  else if (rejectedAt(video, step))
    foot = bar(
      "x",
      step.comment
        ? `You rejected this video: ${step.comment}`
        : "You rejected this video. Nothing more runs for it.",
      null,
    );

  let body: ReactNode;
  if (failed) body = <FailedBody step={step} />;
  else if (step.output === null)
    body = <Waiting step={step} channel={channel} />;
  else if (!output) body = <pre>{pretty(step.output)}</pre>;
  else
    body = (
      <>
        <Notes
          video={video}
          step={step}
          latest={latest}
          output={output}
          auto={auto}
          onLatest={back}
        />
        {options && (
          <>
            <div className="thumb-tools">
              <Segmented
                label="Size"
                value={grid ? "grid" : "large"}
                choices={[
                  ["large", "Large"],
                  ["grid", "On a phone's grid"],
                ]}
                onChange={(size) => setGrid(size === "grid")}
              />
              {!grid && (
                <label>
                  <input
                    type="checkbox"
                    name="cuts"
                    checked={cuts}
                    onChange={(e) => setCuts(e.target.checked)}
                  />
                  Show what gets cut
                </label>
              )}
            </div>
            <Choose
              {...{ video, channel, grid, cuts, place }}
              onPlace={setPlace}
              choosing={{
                output: options,
                words,
                input: step.input,
                selected,
                onSelect: setPicked,
                tag:
                  auto && approved && options.choice.by === "agent"
                    ? "Agent's choice"
                    : "Agent's tip",
              }}
            />
            {changeable && (
              <WordsForm
                at={selected}
                option={options.options[selected]!}
                words={mine!}
                input={step.input}
                first={field}
                onChange={(to) => setTyped({ ...typed, [selected]: to })}
              />
            )}
          </>
        )}
      </>
    );

  return (
    <>
      <div className="stage-body thumb-stage">{body}</div>
      {foot}
      {phone && doing === "change" && (
        <ThumbnailChange
          video={video}
          option={options ? number : null}
          onAgain={() => start("again")}
          onWords={toWords}
          onBack={() => start("back")}
          onReject={atGate ? () => start("reject") : undefined}
          onClose={stop}
        />
      )}
      {phone && doing === "again" && (
        <AgainSheet
          option={options ? number : null}
          pending={busy}
          error={error}
          onSend={(comment, variants) =>
            ask.mutate({
              action: "others",
              comment,
              variantsOf: variants ? selected : null,
            })
          }
          onCancel={stop}
        />
      )}
      {phone && doing === "back" && (
        <BackSheet
          video={video}
          kind="thumbnail"
          onVoice={onVoice}
          onDone={onDone}
          onClose={stop}
        />
      )}
      {doing === "reject" && (
        <Reject
          act={gate}
          failed={false}
          hint="If you only dislike the thumbnails, make them again instead."
          onClose={stop}
        />
      )}
    </>
  );
}

function inUseNote(done: boolean, phone: boolean): string {
  if (done)
    return `${phone ? "Done." : "This video is done."} If you change the thumbnail, the pack updates without another approval. The texts and film stay the same.`;
  return phone
    ? "Approved. If you change it, the pack is made again."
    : "Approved. If you change it, the pack is made again; the film is not.";
}

const isThumbnail = (option: number) => `Option ${option} is the thumbnail`;
/** What the message says after an action that starts a job, or goes on without one. */
function saidOf(action: ThumbnailAction, version: number): string {
  switch (action.action) {
    case "words":
      return `Option ${action.option + 1} is drawn with your words`;
    case "title_card":
      return "A plain title card is used";
    default:
      return `Thumbnail v${version} is being made`;
  }
}

function Choose({
  video,
  channel,
  choosing,
  grid,
  cuts,
  place,
  onPlace,
}: {
  video: VideoDetail;
  channel: Channel | undefined;
  choosing: Parameters<typeof LargeOptions>[0]["choosing"];
  grid: boolean;
  cuts: boolean;
  place: PlaceName;
  onPlace: (place: PlaceName) => void;
}) {
  if (!grid) return <LargeOptions choosing={choosing} cuts={cuts} />;
  return (
    <PhoneGrid
      video={video}
      channelName={channel?.name}
      choosing={choosing}
      place={place}
      onPlace={onPlace}
    />
  );
}

/** Why these three, and whether they still fit. */
function Notes({
  video,
  step,
  latest,
  output,
  auto,
  onLatest,
}: {
  video: VideoDetail;
  step: Step;
  latest: Step;
  output: ThumbnailOutput;
  auto: boolean;
  onLatest: () => void;
}) {
  const options = output.type === "options" ? output : null;
  const chosen = options?.options[options.choice.option];
  const number = (options?.choice.option ?? 0) + 1;
  if (step.id !== latest.id) {
    let used = "None of its options was used.";
    if (step.status === "approved")
      used =
        latest.status === "approved"
          ? `${options ? `Option ${number}` : "A plain title card"} was used until v${latest.version} was approved.`
          : `${options ? `Option ${number}` : "A plain title card"} was approved here.`;
    return (
      <ThumbnailNote
        icon="history"
        title={`You are looking at v${step.version}`}
        action={
          <button type="button" className="btn sm" onClick={onLatest}>
            Back to v{latest.version}
          </button>
        }
      >
        {used}
      </ThumbnailNote>
    );
  }
  const script = scriptSince(video, step, chosen);
  return (
    <>
      {step.status === "stale" && (
        <ThumbnailNote
          icon="alert"
          tone="bad"
          title={
            script?.gone
              ? "The script changed, and this thumbnail no longer fits"
              : "An earlier step changed"
          }
        >
          {script?.gone
            ? `Script v${script.version} no longer says “${script.gone}”, which the chosen thumbnail uses. Three new ones are made once the earlier steps are approved; you can still use one of these then.`
            : "It stays if the chosen thumbnail uses nothing that changed. Otherwise three new ones are made."}
        </ThumbnailNote>
      )}
      {step.status === "approved" && script && !script.gone && (
        <ThumbnailNote
          icon="check"
          tone="good"
          title="The script changed, the thumbnail stays"
        >
          The chosen thumbnail uses nothing that script v{script.version}{" "}
          changed.
        </ThumbnailNote>
      )}
      {auto && step.status === "approved" && options?.choice.by === "agent" && (
        <ThumbnailNote
          icon="bolt"
          tone="auto"
          title={`The agent chose option ${number}`}
        >
          {options.tip.reason}
        </ThumbnailNote>
      )}
      {options && step.comment && (
        <ThumbnailNote
          icon="refresh"
          title={
            taskOf(step)?.type === "variants"
              ? "Three variants of one option"
              : "Three new options"
          }
        >
          Your comment: “{step.comment}”
        </ThumbnailNote>
      )}
      {!options && (
        <ThumbnailNote icon="info" title="A plain title card is used">
          The publish pack draws it, with the title of the video. You can still
          ask for three options.
        </ThumbnailNote>
      )}
    </>
  );
}

/** While it is made. Words of the owner are drawn without an agent: they show at once. */
function Waiting({
  step,
  channel,
}: {
  step: Step;
  channel: Channel | undefined;
}) {
  const task = taskOf(step);
  if (task?.type !== "redraw") return <Making step={step} channel={channel} />;
  return (
    <Making
      step={step}
      channel={channel}
      picture={
        <div className="thumb-drawing" aria-hidden="true">
          {task.options.map((design, i) => (
            <span
              key={i}
              className={i === task.choice.option ? "thumb now" : "thumb"}
            >
              <LiveThumbnail
                design={design}
                input={step.input}
                stored={undefined}
              />
            </span>
          ))}
        </div>
      }
    />
  );
}

function FailedBody({ step }: { step: Step }) {
  const { failure } = step;
  const stopped = failure?.reason === "cancelled";
  return (
    <div className="state thumb-failed">
      <span className={stopped ? "badge" : "badge danger"}>
        <Icon name="alert" size={20} />
      </span>
      <h2>
        {stopped
          ? "You stopped the thumbnails"
          : "The thumbnails could not be made"}
      </h2>
      <p>
        {failure && !stopped && `${explain(failure.reason, failure.cause)} `}
        The film goes on without it; only the post texts wait.
      </p>
      {failure && !stopped && (
        <details>
          <summary>What went wrong</summary>
          <pre>{failure.detail}</pre>
        </details>
      )}
    </div>
  );
}

function FailedBar({
  video,
  step,
  pending,
  error,
  onTitleCard,
}: {
  video: VideoDetail;
  step: Step;
  pending: boolean;
  error: Error | null;
  onTitleCard: () => void;
}) {
  const phone = usePhone();
  const retry = useRetry(video, step);
  const busy = pending || retry.isPending;
  const buttons = (
    <>
      <button
        type="button"
        className="btn"
        disabled={busy}
        onClick={onTitleCard}
      >
        Use a plain title card
      </button>
      <button
        type="button"
        // Where trying again does not help, it is not the one to press.
        className={step.failure?.cause ? "btn" : "btn primary"}
        disabled={busy}
        onClick={() => retry.mutate()}
      >
        <Icon name="refresh" size={phone ? 17 : 13} />
        Retry
      </button>
    </>
  );
  const shared = {
    icon: "alert",
    note: failedNote(step),
    error: retry.error ?? error,
  } as const;
  return phone ? (
    <PhoneGate {...shared}>{buttons}</PhoneGate>
  ) : (
    <Bar {...shared}>{buttons}</Bar>
  );
}

interface AgainProps {
  /** The option variants are made of; null when there is none. */
  option: number | null;
  pending: boolean;
  error: Error | null;
  onSend: (comment: string, variants: boolean) => void;
  onCancel: () => void;
}

/** What to make, and the owner's words about it: the agent needs some. */
function useAgain({ option, pending, onSend }: AgainProps) {
  const [variants, setVariants] = useState(false);
  const [comment, setComment] = useState("");
  const [missing, setMissing] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const send = () => {
    if (pending) return;
    if (comment.trim()) return onSend(comment.trim(), variants);
    setMissing(true);
    field.current?.focus();
  };
  const fields = (
    <>
      {option !== null && (
        <Segmented
          label="What to make"
          value={variants ? "variants" : "ideas"}
          choices={[
            ["ideas", "Three new ideas"],
            ["variants", `Variants of option ${option}`],
          ]}
          onChange={(what) => setVariants(what === "variants")}
        />
      )}
      <label className="field prose">
        <span>What should be different? The agent reads this.</span>
        <textarea
          ref={field}
          name="comment"
          rows={3}
          maxLength={2000}
          autoFocus
          aria-invalid={missing && !comment.trim()}
          placeholder={
            variants
              ? "For example: keep the picture, try other words"
              : "For example: closer to the subject, and less of a joke"
          }
          value={comment}
          onChange={(e) => setComment(e.target.value)}
        />
      </label>
      {missing && !comment.trim() && (
        <p className="error" role="alert">
          Write a few words first.
        </p>
      )}
    </>
  );
  return { fields, send };
}

function AgainBar(props: AgainProps) {
  const { fields, send } = useAgain(props);
  useKeys({ "mod+enter": send, escape: props.onCancel });
  return (
    <div className="gatebar regenerate thumb-again" data-sends>
      {fields}
      <Problems error={props.error} />
      <div className="actions">
        <button type="button" className="btn ghost" onClick={props.onCancel}>
          Cancel
        </button>
        <button
          type="button"
          className="btn primary"
          disabled={props.pending}
          onClick={send}
        >
          Send
          <kbd>⌘↵</kbd>
        </button>
      </div>
    </div>
  );
}

function AgainSheet(props: AgainProps) {
  const form = useId();
  const { fields, send } = useAgain(props);
  return (
    <Sheet
      title="Make it again"
      light={false}
      onClose={props.onCancel}
      actions={
        <>
          <button type="button" className="btn" onClick={props.onCancel}>
            Cancel
          </button>
          <button
            type="submit"
            form={form}
            className="btn primary"
            disabled={props.pending}
          >
            Send
          </button>
        </>
      }
    >
      <form
        id={form}
        className="phone-again thumb-again"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          send();
        }}
      >
        {fields}
        <Problems error={props.error} />
      </form>
    </Sheet>
  );
}

/** On a phone: everything but Approve. */
function ThumbnailChange({
  video,
  option,
  onAgain,
  onWords,
  onBack,
  onReject,
  onClose,
}: {
  video: VideoDetail;
  option: number | null;
  onAgain: () => void;
  onWords: () => void;
  onBack: () => void;
  /** Left out once one is approved. */
  onReject: (() => void) | undefined;
  onClose: () => void;
}) {
  return (
    <Sheet title="Change…" onClose={onClose}>
      <ul className="phone-rows">
        <Row
          icon="refresh"
          title="Make it again"
          note={
            option === null
              ? "Three ideas to choose from"
              : "Three new ideas, or variants of one"
          }
          onClick={onAgain}
        />
        {option !== null && (
          <Row
            icon="pencil"
            title="Change the words"
            note={`Of option ${option}`}
            onClick={onWords}
          />
        )}
        {video.status === "in_progress" &&
          earlier(video, "thumbnail").length > 0 && (
            <Row
              icon="rewind"
              title="Go back to an earlier step"
              note="Then the later steps that use it run again"
              onClick={onBack}
            />
          )}
      </ul>
      {onReject && (
        <ul className="phone-rows">
          <Row
            danger
            icon="x"
            title="Reject this video"
            note="It stops for good, the film too. It asks you once more."
            onClick={onReject}
          />
        </ul>
      )}
    </Sheet>
  );
}
