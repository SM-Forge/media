import {
  PLATFORM_LABELS,
  type AccountAction,
  type Platform,
  type PostingPlatform,
  type ChannelAccounts,
  type BufferSignIn,
  type SignInAttempt,
} from "@media/schema";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState, useRef } from "react";
import { useApi } from "./api.js";
import { Problems } from "./channel-form.js";
import { PlatformIcon } from "./platform-icon.js";
import { Modal } from "./ui.js";

const isLocal = (name: string) => ["localhost", "127.0.0.1"].includes(name);
const MAX_BYTES = 5 * 1024 * 1024;
/**
 * The browser copies the real picture: the Studio passes no media (TC-6). No
 * platform promises that a page may read it; then the owner uploads one.
 */
async function realPicture(url: string): Promise<Blob | undefined> {
  try {
    const response = await fetch(url, {
      credentials: "omit",
      referrerPolicy: "no-referrer",
    });
    const file = await response.blob();
    return response.ok &&
      file.size <= MAX_BYTES &&
      ["image/png", "image/jpeg", "image/webp"].includes(file.type)
      ? file
      : undefined;
  } catch {
    return undefined;
  }
}

/** The simulator's picture lives in the browser, in place of its .invalid URL.
 * Only the browser PUTs the PNG to the presigned address (TC-6). */
function simulatedPicture(platform: PostingPlatform, choice: number) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 128;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = {
    tiktok: "#222222",
    instagram: "#812750",
    facebook: "#195499",
    youtube_shorts: "#a53826",
  }[platform];
  ctx.fillRect(0, 0, 128, 128);
  ctx.fillStyle = "#ffddb0";
  ctx.beginPath();
  ctx.arc(choice ? 83 : 45, 47, 24, 0, 2 * Math.PI);
  ctx.fill();
  ctx.fillStyle = "#f0996e";
  ctx.beginPath();
  ctx.moveTo(0, 98);
  ctx.lineTo(48, 52);
  ctx.lineTo(128, 115);
  ctx.lineTo(128, 128);
  ctx.lineTo(0, 128);
  ctx.fill();
  ctx.fillStyle = "#16263f";
  ctx.beginPath();
  ctx.moveTo(0, 120);
  ctx.lineTo(96, 65);
  ctx.lineTo(128, 90);
  ctx.lineTo(128, 128);
  ctx.lineTo(0, 128);
  ctx.fill();
  return new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((file) =>
      file
        ? resolve(file)
        : reject(new Error("Could not copy the profile picture.")),
    ),
  );
}

export function AccountSignIn({
  platform,
  id,
  accounts,
  bufferKeys,
  platforms,
  kind,
  close,
  saved,
}: {
  platform: PostingPlatform;
  id: string;
  accounts: ChannelAccounts["accounts"];
  bufferKeys: ChannelAccounts["bufferKeys"];
  /** The channel's list: an account elsewhere gets nothing (FR-PO-12). */
  platforms: readonly Platform[];
  kind: ChannelAccounts["kind"];
  close: () => void;
  saved: (value: ChannelAccounts) => void;
}) {
  const api = useApi();
  const meta = platform === "instagram" || platform === "facebook";
  const company = meta
    ? "Facebook"
    : platform === "tiktok"
      ? "TikTok"
      : "Google";
  const [instagramOnly, setOnly] = useState(false);
  const [choice, pick] = useState(0);
  const [asked, show] = useState<
    "intro" | "allow" | "window" | "cancel" | "done"
  >("intro");
  const begin = useMutation({
    mutationFn: () => api.signIn(platform, instagramOnly),
    onSuccess: () => {
      pick(0);
      show("window");
    },
  });
  // The owner is in the company's window, and the Studio hears of it first.
  const now = useQuery({
    queryKey: ["sign-in", begin.data?.id],
    queryFn: () => api.signInNow(begin.data!.id),
    enabled: asked === "window" && begin.data?.state === "waiting",
    refetchInterval: (q) =>
      q.state.error || (q.state.data && q.state.data.state !== "waiting")
        ? false
        : 2000,
    gcTime: 0,
  });
  const buffer = kind === "real" && platform === "tiktok";
  const replacing = buffer && accounts.some((a) => a.platform === "tiktok");
  const [checked, setChecked] = useState<SignInAttempt>();
  const attempt = checked ?? now.data ?? begin.data;
  const step =
    asked !== "window" || !attempt || attempt.state === "waiting"
      ? asked
      : ({ ready: "pick", cancelled: "cancel", failed: "failed" } as const)[
          attempt.state
        ];
  const selected = attempt?.options[choice];
  const offList = (selected?.profiles ?? [])
    .map((p) => p.platform)
    .filter((p) => !platforms.includes(p));
  const [wanted, want] = useState<readonly PostingPlatform[]>([]);
  const add = offList.filter((p) => wanted.includes(p));
  const [noPicture, setNoPicture] = useState(false);
  const connect = useMutation({
    mutationFn: async () => {
      const pictures: Extract<
        AccountAction,
        { action: "connect" }
      >["pictures"] = {};
      for (const { platform: p, name, picture } of selected!.profiles) {
        if (!picture) continue;
        const same = accounts.find((a) => a.platform === p && a.name === name);
        const file = same?.pictureAssetId
          ? undefined
          : picture === "simulated"
            ? await simulatedPicture(p, choice)
            : await realPicture(picture);
        const its =
          same?.pictureAssetId ??
          (file && (await api.uploadAsset("brand", file, id)));
        if (its) pictures[p] = its;
        else setNoPicture(true);
      }
      return api.changeAccounts(id, {
        action: "connect",
        signIn: attempt!.id,
        choice,
        pictures,
        ...(add.length > 0 && { add }),
      });
    },
    onSuccess: (value) => {
      saved(value);
      show("done");
    },
  });
  const pending = connect.isPending || begin.isPending;
  const title = {
    intro: meta
      ? "Connect Instagram and Facebook"
      : `Connect ${PLATFORM_LABELS[platform]}`,
    allow: `${company} sign-in`,
    window: `${company} sign-in`,
    pick: meta && !instagramOnly ? "Which Page?" : "Which account?",
    cancel: "Nothing was connected",
    failed: "Sign-in failed",
    done: "Connected",
  }[step];
  const back = () => {
    connect.reset();
    begin.reset();
    setNoPicture(false);
    setChecked(undefined);
    show(buffer ? "intro" : "allow");
  };
  return (
    <Modal
      labelledBy="sign-in"
      onClose={() => {
        if (!pending) close();
      }}
      className="account-dialog"
    >
      <div className="modal-head">
        <h2 id="sign-in" aria-live="polite">
          {title}
        </h2>
      </div>
      <div className="modal-body">
        {step === "intro" && buffer && (
          <BufferForm
            keys={bufferKeys}
            ready={(result) => {
              pick(0);
              setChecked(result);
              show("window");
            }}
          />
        )}
        {step === "intro" && !buffer && (
          <>
            <div className="actions">
              {(meta ? (["instagram", "facebook"] as const) : [platform]).map(
                (p) => (
                  <PlatformIcon platform={p} key={p} size={26} />
                ),
              )}
            </div>
            <p>
              {meta
                ? "One sign-in connects both. Link a professional Instagram account to a Facebook Page you manage."
                : platform === "tiktok"
                  ? "Choose a simulated TikTok account."
                  : "Choose the Google account that owns your YouTube channel."}
            </p>
            <p>
              Allow the Studio to post videos and read their numbers. It never
              sees your password.
            </p>
          </>
        )}
        {step === "allow" && (
          <>
            <p>
              {kind === "simulated"
                ? "Simulated sign-in. No real account is used."
                : `${company} asks what the Studio may do. Leave everything ticked: without it a post or its numbers are missing.`}
            </p>
            {meta && (
              <label>
                <input
                  type="checkbox"
                  disabled={pending}
                  checked={!instagramOnly}
                  onChange={(e) => setOnly(!e.target.checked)}
                />{" "}
                Include my Facebook Page
              </label>
            )}
          </>
        )}
        {step === "window" && attempt?.url && (
          <>
            <p>
              Sign in in the window of {company}, then come back here. This page
              goes on by itself.
            </p>
            {attempt.backHere && !isLocal(window.location.hostname) && (
              <p role="alert">
                Do this on the computer the Studio runs on: {company} sends you
                back to an address that only works there.
              </p>
            )}
            <p>
              <a
                className="btn primary"
                href={attempt.url}
                target="_blank"
                rel="noreferrer"
              >
                Open the {company} window
              </a>
            </p>
            {!now.error && <p role="status">Waiting for you…</p>}
          </>
        )}
        {step === "failed" && (
          <p>{company} gave no access. Your accounts are unchanged.</p>
        )}
        {step === "cancel" && (
          <p>You cancelled sign-in. Your accounts are unchanged.</p>
        )}
        {step === "pick" && (
          <>
            {attempt?.options.map((o, i) => (
              <label key={i}>
                <input
                  type="radio"
                  name="profile"
                  checked={choice === i}
                  disabled={pending}
                  onChange={() => pick(i)}
                />
                <b>{o.name}</b>{" "}
                <span>
                  {o.profiles
                    .map(({ platform: p }) => PLATFORM_LABELS[p])
                    .join(" and ")}
                </span>
              </label>
            ))}
            {!selected && (
              <p>
                {!attempt?.without.length && kind === "real"
                  ? meta
                    ? "No Facebook Page came back. You need a Page you manage. Tick it in the window and allow everything; if it belongs to a Business portfolio, tick the portfolio too."
                    : "This Google account has no YouTube channel."
                  : "No account came back. Allow access and try again."}
              </p>
            )}
            {attempt?.without.map((w, i) => (
              <p key={i}>
                <b>{w.name}</b> cannot be used:{" "}
                {w.missing.instagram === "not_linked" && instagramOnly
                  ? "no professional Instagram account is linked to it."
                  : "something was not allowed in the window."}
              </p>
            ))}
            {offList.length > 0 && (
              <fieldset className="account-add">
                <legend>
                  Not on this channel’s list of platforms. Post there too?
                </legend>
                {offList.map((p) => (
                  <label key={p}>
                    <input
                      type="checkbox"
                      name={`add-${p}`}
                      disabled={pending}
                      checked={wanted.includes(p)}
                      onChange={(e) =>
                        want(
                          e.target.checked
                            ? [...wanted, p]
                            : wanted.filter((x) => x !== p),
                        )
                      }
                    />{" "}
                    Add {PLATFORM_LABELS[p]} to the list
                  </label>
                ))}
                <p>Without it the account is connected, and gets no videos.</p>
              </fieldset>
            )}
            {replacing && (
              <p>
                Choose the account for this channel. This replaces the key on
                every channel that uses it and whose account the new key can
                reach.
              </p>
            )}
            {!buffer && accounts.length > 0 && (
              <p>
                This replaces the accounts shown above for this channel. A
                missing account will need another sign-in.
              </p>
            )}
          </>
        )}
        {step === "done" && selected && (
          <>
            {selected.profiles.map(({ platform: p }) => (
              <p key={p}>
                <PlatformIcon platform={p} decorative /> {PLATFORM_LABELS[p]}{" "}
                connected.
              </p>
            ))}
            {connect.data?.unchanged?.map((name) => (
              <p key={name}>
                {name} kept its old key. The new key cannot reach its TikTok
                account.
              </p>
            ))}
            {selected.missing.instagram && (
              <p>
                {selected.missing.instagram === "not_allowed"
                  ? "Instagram is missing. Allow everything it asks for when you sign in again."
                  : "Instagram is missing. Link a professional account to this Page in Instagram and try again."}
              </p>
            )}
            {noPicture && (
              <p>
                The profile picture could not be copied. You can upload one
                under “Channel picture”.
              </p>
            )}
            {selected.missing.facebook && (
              <p>
                Facebook is missing. Include the Page when you sign in again.
              </p>
            )}
          </>
        )}
        <Problems error={begin.error ?? now.error ?? connect.error} />
      </div>
      <div className="modal-foot">
        <button
          className="btn"
          type="button"
          disabled={pending}
          onClick={
            step === "allow" || step === "window"
              ? () => show("cancel")
              : step === "pick"
                ? back
                : close
          }
        >
          {
            {
              intro: "Cancel",
              window: "Cancel sign-in",
              failed: "Close",
              allow: "Cancel sign-in",
              pick: "Back",
              cancel: "Close",
              done: "Close",
            }[step]
          }
        </button>
        {step === "intro" && !buffer && (
          <button type="button" className="btn primary" onClick={back}>
            Go to sign-in
          </button>
        )}
        {step === "allow" && (
          <button
            type="button"
            className="btn primary"
            disabled={pending}
            onClick={() => begin.mutate()}
          >
            {kind === "simulated" ? "Allow" : "Continue"}
          </button>
        )}
        {step === "pick" && selected && (
          <button
            type="button"
            className="btn primary"
            disabled={pending}
            onClick={() => connect.mutate()}
          >
            {pending ? "Connecting…" : "Use this one"}
          </button>
        )}
        {(step === "cancel" ||
          step === "failed" ||
          (step === "window" && now.error) ||
          (step === "pick" && !selected) ||
          (step === "done" && Object.keys(selected!.missing).length > 0)) && (
          <button type="button" className="btn primary" onClick={back}>
            Try again
          </button>
        )}
      </div>
    </Modal>
  );
}

// Keep the key out of React state and the mutation cache.
function BufferForm({
  keys,
  ready,
}: {
  keys: ChannelAccounts["bufferKeys"];
  ready: (result: SignInAttempt) => void;
}) {
  const api = useApi();
  const field = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  if (location.protocol !== "https:" && !isLocal(location.hostname))
    return <p role="alert">Open the Studio over HTTPS to connect TikTok.</p>;
  const check = async (input: BufferSignIn) => {
    setPending(true);
    setError(null);
    try {
      ready(await api.bufferSignIn(input));
    } catch (e) {
      setError(e instanceof Error ? e : new Error("Could not check the key."));
    } finally {
      setPending(false);
    }
  };
  return (
    <>
      {keys?.map(({ accountId, channel }) => (
        <button
          type="button"
          className="btn"
          key={accountId}
          disabled={pending}
          onClick={() => {
            field.current!.value = "";
            void check({ accountId });
          }}
        >
          Use the key of {channel}
        </button>
      ))}
      <p>
        In{" "}
        <a
          href="https://publish.buffer.com/settings/api"
          target="_blank"
          rel="noreferrer"
        >
          Buffer → Settings → API
        </a>
        , create a personal key for the Studio. Allow account:read, posts:read,
        posts:write, assets:read, assets:write and insightsRead for post
        numbers.
      </p>
      <label className="buffer-key">
        Buffer API key
        <input
          ref={field}
          type="password"
          autoComplete="off"
          maxLength={2048}
          disabled={pending}
        />
      </label>
      <button
        type="button"
        className="btn primary"
        disabled={pending}
        onClick={() => {
          const key = field.current!.value.trim();
          field.current!.value = "";
          void check({ key });
        }}
      >
        {pending ? "Checking…" : "Check key"}
      </button>
      <Problems error={error} />
    </>
  );
}
