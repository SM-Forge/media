import {
  ResearchBrief,
  ScriptOutput,
  type GateAction,
  type Step,
} from "@media/schema";
import { useId, useState, type ReactNode } from "react";
import { Problems } from "./channel-form.js";
import { Icon } from "./icons.js";
import { useKeys } from "./keys.js";
import { VisualGrid } from "./visuals.js";
import {
  RepeatChecks,
  ScriptChecks,
  SECTION_LABELS,
  withHook,
} from "./step-views.js";

// FR-PL-3 "edit": the script and the research as forms, any step as JSON. The
// Studio checks what is saved against the step's rules, whichever was used.

export const pretty = (value: unknown) => JSON.stringify(value, null, 2);

function Text({
  label,
  name,
  rows,
  value,
  onChange,
}: {
  label: string;
  name: string;
  /** More than one line. */
  rows?: number;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <label className="field prose">
      <span>{label}</span>
      {rows ? (
        <textarea
          name={name}
          rows={rows}
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
      ) : (
        <input
          name={name}
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
    </label>
  );
}

/** One entry per line; empty lines are dropped when it is saved. */
function Lines({
  value,
  onChange,
  ...field
}: {
  label: string;
  name: string;
  value: string[];
  onChange: (value: string[]) => void;
}) {
  return (
    <Text
      {...field}
      label={`${field.label} (one per line)`}
      rows={Math.max(2, value.length + 1)}
      value={value.join("\n")}
      onChange={(text) => onChange(text === "" ? [] : text.split("\n"))}
    />
  );
}

const replaced = <T,>(all: readonly T[], at: number, item: T): T[] =>
  all.map((x, i) => (i === at ? item : x));

function ScriptForm({
  value,
  input,
  onChange,
}: {
  value: ScriptOutput;
  input: unknown;
  onChange: (value: ScriptOutput) => void;
}) {
  // The hook section always is the chosen hook, so it has one place to edit.
  const set = (script: ScriptOutput) =>
    onChange(withHook(script, script.chosenHook));
  return (
    <>
      <fieldset className="hooks">
        <legend>Hooks: the first words people hear</legend>
        {value.hooks.map((h, i) => (
          <div key={i} className="hook-edit">
            <label className="hook-pick">
              <input
                type="radio"
                name="hook"
                aria-label={`Open with hook ${i + 1}`}
                checked={value.chosenHook === i}
                onChange={() => set({ ...value, chosenHook: i })}
              />
            </label>
            <Text
              label={`Hook ${i + 1}`}
              name={`hooks.${i}.text`}
              value={h.text}
              onChange={(text) =>
                set({
                  ...value,
                  hooks: replaced(value.hooks, i, { ...h, text }),
                })
              }
            />
          </div>
        ))}
      </fieldset>
      {value.sections.map((s, i) =>
        i === 0 && s.kind === "hook" ? null : (
          <Text
            key={i}
            label={SECTION_LABELS[s.kind]}
            name={`sections.${i}.text`}
            rows={2}
            value={s.text}
            onChange={(text) =>
              set({
                ...value,
                sections: replaced(value.sections, i, { ...s, text }),
              })
            }
          />
        ),
      )}
      <ScriptChecks script={value} input={input} />
      <RepeatChecks script={value} input={input} />
    </>
  );
}

const APP_LISTS = [
  ["features", "What the app does"],
  ["benefits", "What people gain"],
  ["keyScreens", "Screens to show"],
] as const;

function ResearchForm({
  value,
  onChange,
}: {
  value: ResearchBrief;
  onChange: (value: ResearchBrief) => void;
}) {
  const { app, facts, visuals } = value;
  return (
    <>
      <Text
        label="Angle"
        name="angle"
        rows={3}
        value={value.angle}
        onChange={(angle) => onChange({ ...value, angle })}
      />
      <fieldset>
        <legend>Facts</legend>
        {facts.map((f, i) => (
          <div key={i} className="fact-edit">
            <Text
              label={`Fact ${i + 1}`}
              name={`facts.${i}.claim`}
              rows={2}
              value={f.claim}
              onChange={(claim) =>
                onChange({
                  ...value,
                  facts: replaced(facts, i, { ...f, claim }),
                })
              }
            />
            <Text
              label="Its source (a web address)"
              name={`facts.${i}.source`}
              value={f.source}
              onChange={(source) =>
                onChange({
                  ...value,
                  facts: replaced(facts, i, { ...f, source }),
                })
              }
            />
            <button
              type="button"
              className="btn ghost sm"
              aria-label={`Remove fact ${i + 1}`}
              disabled={facts.length === 1}
              onClick={() =>
                onChange({ ...value, facts: facts.filter((_, n) => n !== i) })
              }
            >
              Remove
            </button>
          </div>
        ))}
        <button
          type="button"
          className="btn sm"
          onClick={() =>
            onChange({ ...value, facts: [...facts, { claim: "", source: "" }] })
          }
        >
          <Icon name="plus" size={12} />
          Add a fact
        </button>
      </fieldset>
      {visuals && visuals.length > 0 && (
        <fieldset>
          <legend>What we can show</legend>
          <VisualGrid
            visuals={visuals}
            action={(visual) => (
              <button
                type="button"
                className="btn ghost sm"
                aria-label={`Remove ${visual.shows}`}
                onClick={() =>
                  onChange({
                    ...value,
                    visuals: visuals.filter((v) => v !== visual),
                  })
                }
              >
                Remove
              </button>
            )}
          />
        </fieldset>
      )}
      <Lines
        label="Do not say"
        name="avoid"
        value={value.avoid}
        onChange={(avoid) => onChange({ ...value, avoid })}
      />
      {app && (
        <>
          <Text
            label="Who the app is for"
            name="targetUser"
            value={app.targetUser}
            onChange={(targetUser) =>
              onChange({ ...value, app: { ...app, targetUser } })
            }
          />
          {APP_LISTS.map(([key, label]) => (
            <Lines
              key={key}
              label={label}
              name={key}
              value={app[key]}
              onChange={(list) =>
                onChange({ ...value, app: { ...app, [key]: list } })
              }
            />
          ))}
        </>
      )}
    </>
  );
}

const filled = (list: string[]) => list.filter((x) => x.trim() !== "");

/** What a form holds, without the empty lines of its lists. */
function cleaned(brief: ResearchBrief): ResearchBrief {
  const { app } = brief;
  return {
    ...brief,
    avoid: filled(brief.avoid),
    ...(app
      ? {
          app: {
            ...app,
            features: filled(app.features),
            benefits: filled(app.benefits),
            keyScreens: filled(app.keyScreens),
          },
        }
      : {}),
  };
}

/** A step's output being edited, and the bar that saves it as a new version. */
export function Editor({
  step,
  note,
  act,
  onCancel,
}: {
  step: Step;
  /** What saving does, for the bar. */
  note: string;
  act: {
    mutate: (action: GateAction) => void;
    isPending: boolean;
    error: Error | null;
  };
  onCancel: () => void;
}) {
  const id = useId();
  const script = step.kind === "script" ? ScriptOutput : null;
  const research = step.kind === "research" ? ResearchBrief : null;
  const schema = script ?? research;
  const [draft, setDraft] = useState<unknown>(step.output);
  const [json, setJson] = useState<string | null>(() =>
    schema?.safeParse(step.output).success ? null : pretty(step.output),
  );
  const [problem, setProblem] = useState<string | null>(null);
  const formOutput = () => (research ? cleaned(draft as ResearchBrief) : draft);

  const parsed = (): { value: unknown } | null => {
    try {
      return { value: JSON.parse(json!) as unknown };
    } catch {
      setProblem("This is not valid JSON.");
      return null;
    }
  };
  const toForm = () => {
    // Untouched, it goes back even while it is unfinished.
    if (json === pretty(formOutput())) {
      setProblem(null);
      setJson(null);
      return;
    }
    const read = parsed();
    if (!read) return;
    const known = schema!.safeParse(read.value);
    if (!known.success) {
      setProblem("The form cannot show this: a field is missing or wrong.");
      return;
    }
    setProblem(null);
    setDraft(known.data);
    setJson(null);
  };
  const save = () => {
    if (act.isPending) return;
    if (json === null) {
      act.mutate({ action: "edit", output: formOutput() });
      return;
    }
    const read = parsed();
    if (!read) return;
    setProblem(null);
    act.mutate({ action: "edit", output: read.value });
  };
  useKeys({ "mod+enter": save, escape: onCancel });

  let body: ReactNode;
  if (json !== null)
    body = (
      <label className="field">
        <span>The whole step, as data (JSON)</span>
        <textarea
          name="output"
          rows={26}
          spellCheck={false}
          value={json}
          onChange={(e) => setJson(e.target.value)}
        />
      </label>
    );
  else if (script)
    body = (
      <ScriptForm
        value={draft as ScriptOutput}
        input={step.input}
        onChange={setDraft}
      />
    );
  else
    body = <ResearchForm value={draft as ResearchBrief} onChange={setDraft} />;

  return (
    <>
      <div className="stage-body">
        <div className="reading editing" role="group" aria-labelledby={id}>
          <div className="edit-head">
            <h3 id={id}>Your edit</h3>
            {schema && (
              <button
                type="button"
                className="btn ghost sm"
                onClick={() =>
                  json === null ? setJson(pretty(formOutput())) : toForm()
                }
              >
                {json === null ? "Edit as data (JSON)" : "Back to the form"}
              </button>
            )}
          </div>
          {body}
        </div>
      </div>
      <div className="gatebar">
        <div className="gate-note">
          {problem ? (
            <p role="alert" className="error">
              {problem}
            </p>
          ) : act.error ? (
            <Problems error={act.error} />
          ) : (
            <p>{note}</p>
          )}
        </div>
        <button type="button" className="btn ghost" onClick={onCancel}>
          Cancel
        </button>
        <button
          type="button"
          className="btn primary"
          disabled={act.isPending}
          onClick={save}
        >
          Save edit
          <kbd>⌘↵</kbd>
        </button>
      </div>
    </>
  );
}
