import {
  BLIND_TEST_MAX_SENTENCES,
  LIBRARY_VOICES,
  sameVoice,
  TEST_TEXT_MAX_LENGTH,
  type BlindTest,
  type BlindTestEntry,
  type BlindVote,
  type Language,
  type Voice,
} from "@media/schema";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getRouteApi, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useApi } from "./api.js";
import { Problems } from "./channel-form.js";
import { Icon } from "./icons.js";
import { moment, useLinuxVoices } from "./live.js";
import { QueryState } from "./status.js";
import { player } from "./take-player.js";
import { EmptyState, PageHead, Segmented, useUi } from "./ui.js";
import { BLIND_LINES, speakerLine } from "./voice-draft.js";
import { PlayButton, Progress, usePlay } from "./voice-takes.js";
import { useVoices, UseDialog } from "./voices.js";

// The blind listening test (PRD FR-VO-9). The Studio keeps who speaks to
// itself until the last vote, so nothing on this page can give it away.

const route = getRouteApi("/voices/blind-test/$testId");
const REFRESH_MS = 1_000;

/** What can be tested: every saved version, and the AI voices as they are. */
interface Option {
  key: string;
  name: string;
  about: string;
  entry: BlindTestEntry;
  /** Shown before the owner asks for more. */
  first: boolean;
  /** What a sound of it takes to make. */
  seconds: number;
}

function optionsIn(
  language: Language,
  voices: readonly Voice[],
  linux: boolean,
): Option[] {
  const saved = voices
    .filter((v) => v.language === language)
    .flatMap((v) =>
      v.versions
        .filter((version) => !linux || version.config.source !== "clone")
        .map((version, i) => ({
          key: version.id,
          name: `${v.name} v${version.version}`,
          about: speakerLine(version.config, language),
          entry: { versionId: version.id },
          first: i === 0,
          seconds: version.config.source === "clone" ? 30 : 10,
        })),
    );
  const library = LIBRARY_VOICES.filter((v) => v.language === language).map(
    (v, i) => ({
      key: v.id,
      name: v.name,
      about: "AI voice, untouched",
      entry: { libraryVoice: v.id },
      first: i === 0,
      seconds: 10,
    }),
  );
  return [...saved, ...library];
}

export function BlindTestsPage() {
  const voices = useVoices();
  const linux = useLinuxVoices();
  const [language, setLanguage] = useState<Language>("en");
  return (
    <section className="blind">
      <PageHead title="Blind test">
        Hear the same sentences without knowing who speaks. Your ears decide,
        not the name.
      </PageHead>
      {voices.data ? (
        <>
          <Segmented
            label="Language"
            value={language}
            options={[
              ["en", "English"],
              ["fr", "French"],
            ]}
            onChange={setLanguage}
          />
          <Setup
            key={language}
            language={language}
            options={optionsIn(language, voices.data, linux)}
          />
          <Earlier />
        </>
      ) : (
        <QueryState
          pending={voices.isPending}
          shape="blindTest"
          error={voices.error}
          retry={voices.refetch}
        />
      )}
    </section>
  );
}

function Setup({
  language,
  options,
}: {
  language: Language;
  options: Option[];
}) {
  const api = useApi();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [picked, setPicked] = useState<string[]>([]);
  const [added, setAdded] = useState<string[]>([]);
  const [lines, setLines] = useState(BLIND_LINES[language]);
  const shown = options.filter((o) => o.first || added.includes(o.key));
  const more = options.filter((o) => !shown.includes(o));
  const chosen = options.filter((o) => picked.includes(o.key));
  const sentences = lines.map((l) => l.trim()).filter(Boolean);
  const seconds =
    sentences.length * chosen.reduce((sum, o) => sum + o.seconds, 0);

  const start = useMutation({
    mutationFn: ([a, b]: Option[]) =>
      api.createBlindTest({
        language,
        entries: [a!.entry, b!.entry],
        sentences,
      }),
    onSuccess: async (test) => {
      queryClient.setQueryData(["blind-test", test.id], test);
      await navigate({
        to: "/voices/blind-test/$testId",
        params: { testId: test.id },
      });
    },
  });
  const toggle = (key: string) =>
    setPicked((was) =>
      was.includes(key) ? was.filter((k) => k !== key) : [...was, key],
    );
  return (
    <>
      <div className="card">
        <div className="card-head">
          <h2>Which voices?</h2>
          <span className="muted">Pick two</span>
        </div>
        <ul className="rows">
          {shown.map((o) => (
            <li key={o.key}>
              <label className="row">
                <input
                  type="checkbox"
                  name={`voice-${o.key}`}
                  checked={picked.includes(o.key)}
                  disabled={picked.length === 2 && !picked.includes(o.key)}
                  onChange={() => toggle(o.key)}
                />
                <span className="row-text">
                  <b title={o.name}>{o.name}</b>
                  <small>{o.about}</small>
                </span>
              </label>
            </li>
          ))}
        </ul>
        {more.length > 0 && (
          <div className="blind-more">
            <select
              className="input"
              name="moreVoices"
              aria-label="Another voice"
              value=""
              onChange={(e) => {
                const key = e.target.value;
                setAdded((was) => [...was, key]);
                if (picked.length < 2) toggle(key);
              }}
            >
              <option value="">Another version or AI voice…</option>
              {more.map((o) => (
                <option key={o.key} value={o.key}>
                  {o.name} ({o.about})
                </option>
              ))}
            </select>
          </div>
        )}
      </div>
      <div className="card">
        <div className="card-head">
          <h2>Which sentences?</h2>
          <span className="muted">One vote each</span>
        </div>
        <ol className="blind-lines">
          {lines.map((line, i) => (
            <li key={i}>
              {/* As tall as its text: styles.css puts the text behind it. */}
              <span className="blind-line" data-text={line}>
                <textarea
                  className="input"
                  name={`sentence-${i}`}
                  aria-label={`Sentence ${i + 1}`}
                  lang={language}
                  rows={1}
                  maxLength={TEST_TEXT_MAX_LENGTH}
                  value={line}
                  // A sentence stays one line, also a pasted one.
                  onKeyDown={(e) => {
                    if (e.key === "Enter") e.preventDefault();
                  }}
                  onChange={(e) => {
                    const text = e.target.value.replace(/\s*\n\s*/g, " ");
                    setLines(lines.map((l, n) => (n === i ? text : l)));
                  }}
                />
              </span>
              <button
                type="button"
                className="btn ghost sm icon-only"
                aria-label={`Remove sentence ${i + 1}`}
                disabled={lines.length === 1}
                onClick={() => setLines(lines.filter((_, n) => n !== i))}
              >
                <Icon name="x" size={13} />
              </button>
            </li>
          ))}
        </ol>
        {lines.length < BLIND_TEST_MAX_SENTENCES && (
          <div className="blind-more">
            <button
              type="button"
              className="btn sm"
              onClick={() => setLines([...lines, ""])}
            >
              <Icon name="plus" size={12} />
              Add a sentence
            </button>
          </div>
        )}
      </div>
      <Problems error={start.error} />
      <button
        type="button"
        className="btn primary"
        disabled={
          chosen.length !== 2 || sentences.length === 0 || start.isPending
        }
        onClick={() => start.mutate(chosen)}
      >
        Start, {sentences.length} {sentences.length === 1 ? "round" : "rounds"}
      </button>
      {chosen.length === 2 && (
        <p className="hint">
          The worker needs about {Math.max(1, Math.round(seconds / 60))} min for
          all the sounds. You can vote on the first ones meanwhile.
        </p>
      )}
    </>
  );
}

const score = ({ entries, rounds }: BlindTest) => {
  const [x, y] = entries!;
  const none = rounds.length - x!.wins - y!.wins;
  return `${x!.name}: ${x!.wins} · ${y!.name}: ${y!.wins}${none > 0 ? ` · no preference: ${none}` : ""}`;
};
/** Null for a tie, and until the last vote. */
const winnerOf = ({ entries }: BlindTest) => {
  if (!entries) return null;
  const [x, y] = entries;
  if (x!.wins === y!.wins) return null;
  return x!.wins > y!.wins ? x! : y!;
};
const verdict = (test: BlindTest) => {
  const winner = winnerOf(test);
  return winner ? `${winner.name} wins` : "It's a tie";
};

function Earlier() {
  const api = useApi();
  const tests = useQuery({
    queryKey: ["blind-tests"],
    queryFn: api.blindTests,
  });
  if (!tests.data?.length) return null;
  return (
    <div className="card">
      <div className="card-head">
        <h2>Earlier tests</h2>
      </div>
      <ul className="rows">
        {tests.data.map((t) => (
          <li key={t.id}>
            <Link
              className="row"
              to="/voices/blind-test/$testId"
              params={{ testId: t.id }}
            >
              <span className="row-text">
                <b title={t.state === "done" ? verdict(t) : undefined}>
                  {t.state === "done" ? verdict(t) : "Not finished"}
                </b>
                <small>
                  {t.state === "done"
                    ? score(t)
                    : `${t.rounds.filter((r) => r.vote).length} of ${t.rounds.length} votes`}
                </small>
              </span>
              <time className="muted" dateTime={t.createdAt}>
                {moment(t.createdAt)}
              </time>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function BlindTestPage() {
  const api = useApi();
  const { testId } = route.useParams();
  const test = useQuery({
    queryKey: ["blind-test", testId],
    queryFn: () => api.blindTest(testId),
    refetchInterval: (q) => {
      const t = q.state.data;
      return t?.state === "running" && t.made < t.total ? REFRESH_MS : false;
    },
  });
  useEffect(() => player.stop, []);
  if (!test.data)
    return (
      <section>
        <PageHead title="Blind test" />
        <QueryState
          pending={test.isPending}
          shape="blindTest"
          error={test.error}
          retry={test.refetch}
        />
      </section>
    );
  if (test.data.state === "done") return <Result test={test.data} />;
  return <Round test={test.data} />;
}

function useDelete(test: BlindTest) {
  const api = useApi();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { confirm, toast } = useUi();
  const remove = useMutation({
    mutationFn: () => api.deleteBlindTest(test.id),
    onSuccess: async () => {
      await navigate({ to: "/voices/blind-test" });
      queryClient.removeQueries({ queryKey: ["blind-test", test.id] });
      await queryClient.invalidateQueries({ queryKey: ["blind-tests"] });
    },
    onError: (error) =>
      toast({
        kind: "error",
        text: "The test was not deleted",
        detail: error.message,
      }),
  });
  return {
    pending: remove.isPending,
    ask: async (title: string, yes: string) => {
      const sure = await confirm({
        title,
        body: "Its sounds and its votes are deleted for good.",
        confirm: yes,
        danger: true,
      });
      if (sure) remove.mutate();
    },
  };
}

function Round({ test }: { test: BlindTest }) {
  const api = useApi();
  const queryClient = useQueryClient();
  const { toast } = useUi();
  const play = usePlay();
  const remove = useDelete(test);
  const at = test.rounds.findIndex((r) => r.vote === null);
  const round = test.rounds[at]!;
  const vote = useMutation({
    mutationFn: (choice: BlindVote) =>
      api.voteBlind(test.id, { round: at, vote: choice }),
    onMutate: player.stop,
    onSuccess: async (next) => {
      queryClient.setQueryData(["blind-test", test.id], next);
      await queryClient.invalidateQueries({ queryKey: ["blind-tests"] });
    },
    onError: (error) =>
      toast({
        kind: "error",
        text: "The vote was not kept",
        detail: error.message,
      }),
  });
  const { sounds } = round;
  return (
    <section className="blind">
      <PageHead
        title="Which one sounds better?"
        actions={
          <>
            <span className="mono muted">
              {at + 1} / {test.rounds.length}
            </span>
            <button
              type="button"
              className="btn sm"
              disabled={remove.pending}
              onClick={() =>
                void remove.ask("Stop this blind test?", "Yes, stop it")
              }
            >
              Stop the test
            </button>
          </>
        }
      >
        <span lang={test.language}>“{round.text}”</span>
      </PageHead>
      {sounds ? (
        <>
          <div className="ab">
            {(["a", "b"] as const).map((side) => {
              // The round is in the key: each round starts from silence.
              const sound = `blind-${at}-${side}`;
              const name = side.toUpperCase();
              return (
                <div key={side}>
                  <PlayButton
                    sound={sound}
                    label={name}
                    onClick={() => play(sound, sounds[side])}
                  />
                  <b>{name}</b>
                  <Progress sound={sound} />
                </div>
              );
            })}
          </div>
          <div className="ab-votes">
            {(
              [
                ["a", "A sounds better"],
                ["none", "No preference"],
                ["b", "B sounds better"],
              ] as const
            ).map(([choice, words]) => (
              <button
                key={choice}
                type="button"
                className={choice === "none" ? "btn ghost" : "btn"}
                disabled={vote.isPending}
                onClick={() => vote.mutate(choice)}
              >
                {words}
              </button>
            ))}
          </div>
          <p className="hint">
            Who speaks is drawn again for every sentence. You see the names
            after the last vote.
          </p>
        </>
      ) : test.state === "failed" ? (
        <EmptyState
          icon="alert"
          title="A sound of this test is missing"
          action={
            <Link className="btn" to="/voices/blind-test">
              Start a new test
            </Link>
          }
        >
          The worker could not make it, or it is older than 14 days.
        </EmptyState>
      ) : (
        <div className="state" role="status">
          <span className="spinner" />
          <p>
            The worker is making the sounds: {test.made} of {test.total}. This
            round opens when both of its sounds are there.
          </p>
        </div>
      )}
    </section>
  );
}

function Result({ test }: { test: BlindTest }) {
  const api = useApi();
  const queryClient = useQueryClient();
  const play = usePlay();
  const { toast } = useUi();
  const remove = useDelete(test);
  const voices = useVoices().data ?? [];
  const [using, setUsing] = useState<string | null>(null);
  const winner = winnerOf(test);
  const linux = useLinuxVoices();
  const entries = test.entries!;

  const versions = voices
    .filter((v) => v.language === test.language)
    .flatMap((voice) => voice.versions.map((version) => ({ voice, version })));
  const saved =
    winner &&
    (versions.find((x) => x.version.id === winner.versionId) ??
      versions.find((x) =>
        sameVoice(x.version.config, winner.voice, test.language),
      ));
  /** A channel speaks with a saved voice: an AI voice as it is becomes one first. */
  const use = useMutation({
    mutationFn: async () => {
      if (saved) return saved.version.id;
      const made = await api.createVoice({
        name: winner!.name,
        language: test.language,
        voice: winner!.voice,
        takeIds: [],
      });
      await queryClient.invalidateQueries({ queryKey: ["voices"] });
      return made.versions[0]!.id;
    },
    onSuccess: setUsing,
    onError: (error) =>
      toast({
        kind: "error",
        text: "This voice could not be saved",
        detail: error.message,
      }),
  });
  const used = versions.find((x) => x.version.id === using);
  return (
    <section className="blind">
      <PageHead
        title={verdict(test)}
        actions={
          <button
            type="button"
            className="btn sm"
            disabled={remove.pending}
            onClick={() =>
              void remove.ask("Delete this blind test?", "Delete the test")
            }
          >
            Delete
          </button>
        }
      >
        {score(test)}
      </PageHead>
      <div className="actions">
        {winner && !(linux && winner.voice.source === "clone") && (
          <button
            type="button"
            className="btn primary"
            disabled={use.isPending}
            onClick={() => use.mutate()}
          >
            Use {winner.name} on a channel
          </button>
        )}
        <Link className="btn" to="/voices/blind-test">
          Run another test
        </Link>
      </div>
      <div className="card">
        <div className="card-head">
          <h2>Your votes</h2>
        </div>
        <ul className="rows">
          {test.rounds.map((r, i) => (
            <li key={i} className="row blind-round">
              <span className="row-text">
                <b lang={test.language}>“{r.text}”</b>
                <small>
                  {r.vote === "none"
                    ? "No preference"
                    : `You preferred ${entries[r.vote === "a" ? r.a! : 1 - r.a!]!.name}`}
                </small>
              </span>
              {r.sounds &&
                (["a", "b"] as const).map((side) => {
                  const sound = `blind-${i}-${side}`;
                  const { name } = entries[side === "a" ? r.a! : 1 - r.a!]!;
                  return (
                    <span key={side} className="blind-who">
                      <PlayButton
                        sound={sound}
                        label={`${name}, sentence ${i + 1}`}
                        onClick={() => play(sound, r.sounds![side])}
                      />
                      <small>{name}</small>
                    </span>
                  );
                })}
            </li>
          ))}
        </ul>
      </div>
      {used && (
        <UseDialog
          voice={used.voice}
          version={used.version}
          onClose={() => setUsing(null)}
        />
      )}
    </section>
  );
}
