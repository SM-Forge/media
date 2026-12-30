import {
  PLATFORM_LABELS,
  PostingPlatform,
  type ChannelAccounts,
  type Channel,
  type AccountAction,
} from "@media/schema";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useApi } from "./api.js";
import { AccountSignIn } from "./account-sign-in.js";
import { ChannelPicture } from "./channel-picture.js";
import { Problems } from "./channel-form.js";
import { PlatformIcon } from "./platform-icon.js";
import { shortDay, timeOf } from "./calendar-week.js";
import { Modal } from "./ui.js";
import "./accounts.css";

type Row = ChannelAccounts["accounts"][number];
const status = {
  connected: "Connected",
  ending: "Access ends soon",
  sign_in: "Sign in again",
  refused: "Refused",
  off: "Not connected",
};
const action = {
  connected: "",
  ending: "Renew access",
  sign_in: "Sign in again",
  refused: "Check again",
  off: "Connect",
};
const date = (value: string) =>
  new Date(value).toLocaleDateString("en-GB", { dateStyle: "medium" });
const moment = (value: string) =>
  `${date(value)} at ${timeOf(new Date(value))}`;
function details(p: PostingPlatform, buffer: boolean, a?: Row) {
  if (!a)
    return {
      tiktok:
        "Videos go to one TikTok account. Until it is connected you post there yourself.",
      instagram: "Use a professional account linked to your Facebook Page.",
      facebook: "Videos go to a Page you manage, not your personal profile.",
      youtube_shorts: "Shorts go to one YouTube channel.",
    }[p];
  switch (a.state) {
    case "ending":
      // Only the owner can renew it: Google ends it whatever the Studio does.
      if (p === "youtube_shorts")
        return `Access ends on ${moment(a.endsAt!)}. Sign in again before then: after it, posts wait.`;
      return `Access ends on ${date(a.endsAt!)}. The Studio will try to renew it automatically.`;
    case "sign_in":
      if (buffer)
        return "Buffer refused the key, so posts wait. Paste a new key.";
      return "Posts wait until you sign in again.";
    case "refused":
      if (buffer)
        return "Buffer cannot reach this account, so posts wait. Reconnect TikTok in Buffer, then check again.";
      return p === "youtube_shorts" || p === "tiktok"
        ? `This account cannot post. Check the account on ${PLATFORM_LABELS[p]}, then try again.`
        : `${PLATFORM_LABELS[p]} does not let the Studio post here. Check two things, then try again: you need a role of your own on the Facebook Page (one that comes from a Business portfolio is not enough), and the account must not wait for you to confirm something.`;
    case "connected": {
      const planned = a.planned
        ? `${a.planned} planned here.`
        : "Nothing planned here now.";
      return p === "youtube_shorts" && a.endsAt
        ? `${planned} Access ends on ${moment(a.endsAt)}.`
        : planned;
    }
  }
}

/** What the owner loses control of, before they say yes to it. */
function Stays({
  platform,
  left,
}: {
  platform: PostingPlatform;
  left: Row["left"];
}) {
  const name = PLATFORM_LABELS[platform];
  return (
    <div role="alert" className="account-stays">
      <p>
        <b>
          The Studio tries to take {left.length === 1 ? "this video" : "these"}{" "}
          back from {name}. If it cannot, only you can do it, on {name}:
        </b>
      </p>
      <ul>
        {left.map((l) => (
          <li key={l.videoId}>
            <b>{l.title}</b>:{" "}
            {l.what === "goes_out"
              ? `goes online by itself on ${shortDay(new Date(l.plannedAt))}, ${timeOf(new Date(l.plannedAt))}.`
              : l.what === "unsure"
                ? `may be online already. Its hour was ${shortDay(new Date(l.plannedAt))}, ${timeOf(new Date(l.plannedAt))}.`
                : "is hidden there, and stays hidden."}{" "}
            {l.link ? (
              <a href={l.link} target="_blank" rel="noreferrer">
                Remove it on {name}
              </a>
            ) : (
              l.what === "unsure" && `Look at your profile on ${name}.`
            )}
          </li>
        ))}
      </ul>
      {left.some((l) => l.what !== "hidden") && (
        <p>
          The Studio cannot see {left.length === 1 ? "it" : "them"} there after
          that. It sends no second one before you say on the page of the post
          that the first is not there: removed by you, or not online ten minutes
          after its hour.
        </p>
      )}
    </div>
  );
}

export function AccountsPanel({
  channel,
  locked = false,
  compact = false,
}: {
  channel: Channel;
  locked?: boolean;
  compact?: boolean;
}) {
  const { id } = channel;
  const api = useApi();
  const cache = useQueryClient();
  const queryKey = ["accounts", id];
  const list = useQuery({
    queryKey,
    queryFn: () => api.accounts(id),
    refetchInterval: 60000,
  });
  const [login, signIn] = useState<PostingPlatform>();
  const [removing, ask] = useState<PostingPlatform>();
  const [keep, setKeep] = useState(true);
  const saved = (value: ChannelAccounts) => {
    cache.setQueryData(queryKey, value);
    for (const key of [
      ["channel", id],
      ["channels"],
      ["storage"],
      ["calendar"],
    ])
      void cache.invalidateQueries({ queryKey: key });
  };
  const change = useMutation({
    mutationFn: async (input: AccountAction | File) => {
      if (input instanceof File) {
        if (
          input.size > 5242880 ||
          !["image/png", "image/jpeg", "image/webp"].includes(input.type)
        )
          throw new Error("Choose a PNG, JPEG or WebP of up to 5 MB.");
        return api.changeAccounts(id, {
          action: "picture",
          assetId: await api.uploadAsset("brand", input, id),
        });
      }
      return api.changeAccounts(id, input);
    },
    onSuccess: (value) => {
      saved(value);
      ask(undefined);
    },
    onError: () => void list.refetch(),
  });
  if (!list.data)
    return list.error ? (
      <Problems error={list.error} />
    ) : (
      <p role="status">Loading accounts…</p>
    );
  const { available, kind, on, accounts, aiLabel, platforms } = list.data;
  const showTikTok =
    on.includes("tiktok") || accounts.some((a) => a.platform === "tiktok");
  const shown = PostingPlatform.options.filter(
    (p) => p !== "tiktok" || showTikTok,
  );
  const off = shown.filter((p) => !on.includes(p));
  const busy = change.isPending || locked;
  const remove = accounts.find((a) => a.platform === removing);
  // It cannot be taken back with an account that is lost, or that just failed to.
  const stays =
    remove &&
    remove.left.length > 0 &&
    (["sign_in", "refused"].includes(remove.state) || change.isError)
      ? remove.left
      : [];
  const picture = (assetId: string | null) =>
    change.mutate({ action: "picture", assetId });
  return (
    <div className="channel-accounts">
      <p className="account-note">
        {!available
          ? "Accounts can’t be connected yet. The Studio needs its account key and a posting service."
          : locked
            ? "Connections are disabled for sample and archived channels."
            : kind === "simulated"
              ? "Simulated accounts only. Instagram and Facebook share one sign-in. No videos will be posted."
              : `Real accounts: the Studio posts to them for everybody to see. Instagram and Facebook share one sign-in.${
                  off.length
                    ? ` Not set up yet: ${off.map((p) => PLATFORM_LABELS[p]).join(" and ")}.`
                    : ""
                }`}
      </p>
      {!remove && <Problems error={change.error} />}
      <div className={compact ? "account-list compact" : "account-list"}>
        {shown.map((p) => {
          const a = accounts.find((r) => r.platform === p);
          const state = a?.state ?? "off";
          const name = PLATFORM_LABELS[p];
          const buffer = kind === "real" && p === "tiktok" && on.includes(p);
          const label =
            buffer && a && state !== "refused"
              ? "Replace the key"
              : action[state];
          return (
            <section className="card" key={p} aria-label={name}>
              <div className="card-head">
                <PlatformIcon platform={p} decorative size={18} />
                <h2>{name}</h2>
                <span className={`status account-${state}`}>
                  {buffer && state === "sign_in"
                    ? "New key needed"
                    : status[state]}
                </span>
              </div>
              <div className="card-body">
                {a && (
                  <div className="account-who">
                    <span aria-hidden="true">
                      <ChannelPicture id={a.pictureAssetId} name={a.name} />
                    </span>
                    <div>
                      <b>{a.name}</b>
                      <small>Since {date(a.connectedAt)}</small>
                    </div>
                  </div>
                )}
                {a && !platforms.includes(p) && (
                  <div className="account-off-list" role="status">
                    <p>
                      <b>Nothing is posted here.</b> {name} is not on this
                      channel’s list of platforms.
                    </p>
                    <button
                      className="btn"
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        change.mutate({ action: "add_platform", platform: p })
                      }
                    >
                      Add {name} to the list
                    </button>
                  </div>
                )}
                {!compact && <p>{details(p, buffer, a)}</p>}
                <div className="actions">
                  {label && (
                    <button
                      className="btn primary"
                      type="button"
                      aria-label={`${label} — ${name}`}
                      disabled={!available || !on.includes(p) || busy}
                      onClick={() =>
                        state === "refused"
                          ? change.mutate({ action: "check", platform: p })
                          : signIn(p)
                      }
                    >
                      {label}
                    </button>
                  )}
                  {buffer && state === "refused" && (
                    <button
                      className="btn"
                      type="button"
                      aria-label="Replace the key — TikTok"
                      disabled={!available || busy}
                      onClick={() => signIn(p)}
                    >
                      Replace the key
                    </button>
                  )}
                  {a && (
                    <button
                      className="btn"
                      type="button"
                      aria-label={`Disconnect ${name}`}
                      disabled={busy}
                      onClick={() => {
                        change.reset();
                        setKeep(true);
                        ask(p);
                      }}
                    >
                      Disconnect
                    </button>
                  )}
                </div>
                {a && !compact && <small>Checked {date(a.checkedAt)}</small>}
              </div>
            </section>
          );
        })}
      </div>
      {!showTikTok && channel.platforms.includes("tiktok") && (
        <div className="card">
          <div className="card-head">
            <PlatformIcon platform="tiktok" decorative size={18} />
            <h2>TikTok</h2>
            <span className="muted">Post by hand</span>
          </div>
        </div>
      )}
      {!compact && (
        <section className="card" aria-label="AI label">
          <div className="card-head">
            <h2>AI label</h2>
          </div>
          <div className="setting">
            <div>
              <b>Say that it is made with AI</b>
              <small>
                {accounts.some((a) => a.platform === "tiktok")
                  ? "On Instagram, Facebook, YouTube and TikTok, with every video the Studio posts."
                  : `On Instagram, Facebook and YouTube, with every video the Studio posts. On TikTok you say it yourself${on.includes("tiktok") ? " until an account is connected" : ""}.`}
              </small>
            </div>
            <button
              type="button"
              role="switch"
              className="switch"
              aria-label="Say that it is made with AI"
              aria-checked={aiLabel}
              disabled={busy}
              onClick={() =>
                change.mutate({ action: "ai_label", on: !aiLabel })
              }
            />
          </div>
        </section>
      )}
      {!compact && (
        <section className="card">
          <div className="card-head">
            <h2>Channel picture</h2>
          </div>
          <div className="card-body">
            <p>Shown in the Studio. The logo in your videos stays the same.</p>
            <div className="actions">
              {accounts.map(
                (a) =>
                  a.pictureAssetId && (
                    <button
                      key={a.platform}
                      type="button"
                      className="btn"
                      disabled={busy}
                      onClick={() => picture(a.pictureAssetId)}
                    >
                      <span className="picture-choice">
                        <ChannelPicture id={a.pictureAssetId} name={a.name} />
                      </span>
                      Use {PLATFORM_LABELS[a.platform]}
                    </button>
                  ),
              )}
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() => picture(null)}
              >
                Use letters
              </button>
            </div>
            <label className="field">
              Upload a picture
              <input
                type="file"
                name="channelPicture"
                accept="image/png,image/jpeg,image/webp"
                disabled={busy}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) change.mutate(file);
                  e.target.value = "";
                }}
              />
              <small>PNG, JPEG or WebP, up to 5 MB</small>
            </label>
          </div>
        </section>
      )}
      {login && available && on.includes(login) && (
        <AccountSignIn
          id={id}
          platform={login}
          bufferKeys={list.data.bufferKeys}
          accounts={accounts}
          platforms={platforms}
          kind={kind}
          saved={saved}
          close={() => signIn(undefined)}
        />
      )}
      {remove && (
        <Modal
          labelledBy="disconnect"
          className="account-dialog"
          onClose={() => {
            if (!busy) ask(undefined);
          }}
        >
          <div className="modal-head">
            <h2 id="disconnect">
              Disconnect {PLATFORM_LABELS[remove.platform]}?
            </h2>
          </div>
          <div className="modal-body">
            <p>What’s online stays online. The channel picture stays too.</p>
            {remove.platform === "tiktok" && kind === "real" && (
              <p>
                This deletes the key for this channel. To revoke it everywhere,
                open Settings → API in Buffer and revoke the key. Other channels
                using it will need a new key.
              </p>
            )}
            {remove.planned > 0 ? (
              <>
                <p>
                  Planned here: {remove.planned}. The Studio takes back any
                  scheduled uploads first. Other platforms keep their plans.
                </p>
                <label>
                  <input
                    type="radio"
                    name="keep"
                    checked={keep}
                    onChange={() => setKeep(true)}
                  />{" "}
                  Keep in the calendar to post by hand
                </label>
                <label>
                  <input
                    type="radio"
                    name="keep"
                    checked={!keep}
                    onChange={() => setKeep(false)}
                  />{" "}
                  Leave these posts out
                </label>
              </>
            ) : (
              <p>No posts are planned here.</p>
            )}
            {stays.length > 0 && (
              <Stays platform={remove.platform} left={stays} />
            )}
            <Problems error={change.error} />
          </div>
          <div className="modal-foot">
            <button
              className="btn"
              type="button"
              disabled={busy}
              onClick={() => ask(undefined)}
            >
              Keep it
            </button>
            <button
              className="btn danger-solid"
              type="button"
              disabled={busy}
              onClick={() =>
                change.mutate({
                  action: "disconnect",
                  platform: remove.platform,
                  planned: remove.planned,
                  keep,
                  ...(stays.length > 0 && {
                    anyway: stays.map((l) => l.videoId),
                  }),
                })
              }
            >
              {stays.length > 0 ? "Disconnect anyway" : "Disconnect"}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
