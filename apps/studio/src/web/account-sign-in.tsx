import {
  PLATFORM_LABELS,
  type AccountAction,
  type PostingPlatform,
  type ChannelAccounts,
} from "@media/schema";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { useApi } from "./api.js";
import { Problems } from "./channel-form.js";
import { PlatformIcon } from "./platform-icon.js";
import { Modal } from "./ui.js";

/** The simulator's picture lives in the browser, in place of its .invalid URL.
 * Only the browser PUTs the PNG to the presigned address (TC-6). */
function simulatedPicture(platform: PostingPlatform, choice: number) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 128;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = {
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
  close,
  saved,
}: {
  platform: PostingPlatform;
  id: string;
  accounts: ChannelAccounts["accounts"];
  close: () => void;
  saved: (value: ChannelAccounts) => void;
}) {
  const api = useApi();
  const meta = platform !== "youtube_shorts";
  const [instagramOnly, setOnly] = useState(false);
  const [choice, pick] = useState<0 | 1>(0);
  const [step, show] = useState<"intro" | "allow" | "pick" | "cancel" | "done">(
    "intro",
  );
  const options = useMutation({
    mutationFn: () => api.accountOptions(platform, instagramOnly),
    onSuccess: () => {
      pick(0);
      show("pick");
    },
  });
  const selected = options.data?.[choice];
  const connect = useMutation({
    mutationFn: async () => {
      const pictures: Extract<
        AccountAction,
        { action: "connect" }
      >["pictures"] = {};
      for (const { platform: p, name, picture } of selected!.profiles) {
        if (!picture) continue;
        const same = accounts.find((a) => a.platform === p && a.name === name);
        pictures[p] =
          same?.pictureAssetId ??
          (await api.uploadAsset(
            "brand",
            await simulatedPicture(p, choice),
            id,
          ));
      }
      return api.changeAccounts(id, {
        action: "connect",
        platform,
        choice,
        instagramOnly,
        pictures,
      });
    },
    onSuccess: (value) => {
      saved(value);
      show("done");
    },
  });
  const pending = connect.isPending || options.isPending;
  const title = {
    intro: meta ? "Connect Instagram and Facebook" : "Connect YouTube Shorts",
    allow: meta ? "Facebook sign-in" : "Google sign-in",
    pick: meta && !instagramOnly ? "Which Page?" : "Which account?",
    cancel: "Nothing was connected",
    done: "Connected",
  }[step];
  const back = () => {
    connect.reset();
    options.reset();
    show("allow");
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
        {step === "intro" && (
          <>
            <div className="actions">
              {(meta
                ? (["instagram", "facebook"] as const)
                : (["youtube_shorts"] as const)
              ).map((p) => (
                <PlatformIcon platform={p} key={p} size={26} />
              ))}
            </div>
            <p>
              {meta
                ? "One sign-in connects both. Link a professional Instagram account to a Facebook Page you manage."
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
            <p>Simulated sign-in. No real account is used.</p>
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
        {step === "cancel" && (
          <p>You cancelled sign-in. Your accounts are unchanged.</p>
        )}
        {step === "pick" && (
          <>
            {options.data?.map((o, i) => (
              <label key={o.name}>
                <input
                  type="radio"
                  name="profile"
                  checked={choice === i}
                  disabled={pending}
                  onChange={() => pick(i === 0 ? 0 : 1)}
                />
                <b>{o.name}</b>{" "}
                {o.profiles
                  .map(({ platform: p }) => PLATFORM_LABELS[p])
                  .join(" and ")}
              </label>
            ))}
            {!selected && (
              <p>No account came back. Allow access and try again.</p>
            )}
            {accounts.length > 0 && (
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
            {selected.missing.instagram && (
              <p>
                Instagram is missing. Link a professional account to this Page
                in Instagram and try again.
              </p>
            )}
            {selected.missing.facebook && (
              <p>
                Facebook is missing. Include the Page when you sign in again.
              </p>
            )}
          </>
        )}
        <Problems error={options.error ?? connect.error} />
      </div>
      <div className="modal-foot">
        <button
          className="btn"
          type="button"
          disabled={pending}
          onClick={
            step === "allow"
              ? () => show("cancel")
              : step === "pick"
                ? back
                : close
          }
        >
          {
            {
              intro: "Cancel",
              allow: "Cancel sign-in",
              pick: "Back",
              cancel: "Close",
              done: "Close",
            }[step]
          }
        </button>
        {step === "intro" && (
          <button type="button" className="btn primary" onClick={back}>
            Go to sign-in
          </button>
        )}
        {step === "allow" && (
          <button
            type="button"
            className="btn primary"
            disabled={pending}
            onClick={() => options.mutate()}
          >
            Allow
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
          (step === "done" && Object.keys(selected!.missing).length > 0)) && (
          <button type="button" className="btn primary" onClick={back}>
            Try again
          </button>
        )}
      </div>
    </Modal>
  );
}
