import { useEffect, useRef, useState } from "react";
import { ApiError, runTaskStream, type TaskEvent, type TaskInfo, type TaskResponse } from "./api";
import { TaskWorkings } from "./Workings";

// A task: one input in, a typed result out (see the server's core/task.ts).
// No conversation: paste something, run it, check the fields.

const humanise = (key: string) =>
  key
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/_/g, " ")
    .replace(/^./, (c) => c.toUpperCase());

const isLink = (v: unknown): v is string => typeof v === "string" && /^https?:\/\//.test(v);

/** One value of a result: text, a yes or no, a list, or a nested record (such as one day of a plan). */
function Value({ value, labels }: { value: unknown; labels?: Record<string, string> }) {
  if (value === null || value === undefined || (Array.isArray(value) && !value.length)) {
    return <span className="none">—</span>;
  }
  if (typeof value === "boolean") return <>{value ? "Yes" : "No"}</>;
  if (isLink(value)) {
    return (
      <a href={value} target="_blank" rel="noreferrer">
        {value.replace(/^https?:\/\//, "")}
      </a>
    );
  }
  if (Array.isArray(value)) {
    if (value.every((v) => v && typeof v === "object" && !Array.isArray(v))) {
      return (
        <ol className="records">
          {value.map((v, i) => (
            <li key={i}>
              <Record record={v as Record<string, unknown>} labels={labels} />
            </li>
          ))}
        </ol>
      );
    }
    return (
      <ul>
        {value.map((v, i) => (
          <li key={i}>{typeof v === "string" ? v : JSON.stringify(v)}</li>
        ))}
      </ul>
    );
  }
  if (typeof value === "object") return <Record record={value as Record<string, unknown>} labels={labels} />;
  return <>{String(value)}</>;
}

/** A nested record's fields, leaving out ids meant for code (…Slug) and empty ones. */
function Record({ record, labels }: { record: Record<string, unknown>; labels?: Record<string, string> }) {
  const keys = Object.keys(record).filter((k) => !k.endsWith("Slug") && record[k] != null);
  return (
    <dl className="record">
      {keys.map((k) => (
        <div key={k}>
          <dt>{labels?.[k] ?? humanise(k)}</dt>
          <dd>
            <Value value={record[k]} labels={labels} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

interface Step {
  id: string;
  label: string;
  status: "running" | "done" | "error";
  ms?: number;
}

export default function TaskView({ task, model }: { task: TaskInfo; model?: string }) {
  const [input, setInput] = useState("");
  const [pending, setPending] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [result, setResult] = useState<TaskResponse | null>(null);
  const [steps, setSteps] = useState<Step[]>([]);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const resultRef = useRef<HTMLDivElement | null>(null);

  // When the result arrives, bring it into view: a long task's steps can push it off the screen.
  useEffect(() => {
    if (result || error) resultRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [result, error]);

  useEffect(() => {
    if (!pending) return;
    const started = Date.now();
    const timer = setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 250);
    return () => clearInterval(timer);
  }, [pending]);

  async function run(text: string) {
    if (pending || text.trim().length < 10) return;
    setPending(true);
    setElapsed(0);
    setResult(null);
    setError(null);
    setSteps([]);
    abortRef.current = new AbortController();
    // Each look-up as it happens, so a long task shows what it's doing.
    const onEvent = (e: TaskEvent) => {
      if (e.type === "tool_start") {
        setSteps((prev) => [...prev, { id: e.id, label: e.label ?? humanise(e.name), status: "running" }]);
      } else if (e.type === "tool_end") {
        setSteps((prev) =>
          prev.map((st) => (st.id === e.id ? { ...st, status: e.error ? "error" : "done", ms: e.ms } : st)),
        );
      }
    };
    try {
      setResult(await runTaskStream(task.id, text, model, onEvent, abortRef.current.signal));
    } catch (err) {
      setError(
        abortRef.current?.signal.aborted
          ? "Cancelled."
          : err instanceof ApiError
            ? err.message
            : "Something went wrong.",
      );
    } finally {
      setPending(false);
      abortRef.current = null;
    }
  }

  // Fields in the order the domain labelled them, then any others.
  const fields = result?.output
    ? [
        ...Object.keys(task.fieldLabels ?? {}).filter((k) => k in result.output!),
        ...Object.keys(result.output).filter((k) => !(k in (task.fieldLabels ?? {}))),
      ]
    : [];
  const cost = result?.usage.costUsd == null ? null : `$${result.usage.costUsd.toFixed(4)}`;

  return (
    <div className="task">
      <p className="task-description">{task.description}</p>
      <form
        className="ask"
        onSubmit={(e) => {
          e.preventDefault();
          void run(input);
        }}
      >
        <label className="task-label" htmlFor="task-input">
          {task.inputLabel}
        </label>
        <textarea
          id="task-input"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder={task.placeholder}
          maxLength={task.maxInputChars}
          rows={8}
          disabled={pending}
        />
        <div className="controls">
          {pending ? (
            <>
              <span className="thinking">Working… {elapsed}s</span>
              <button type="button" className="secondary" onClick={() => abortRef.current?.abort()}>
                Cancel
              </button>
            </>
          ) : (
            <button type="submit" disabled={input.trim().length < 10}>
              Run
            </button>
          )}
        </div>
      </form>

      {task.examples.length > 0 && !pending && (
        <div className="examples">
          {task.examples.map((ex) => (
            <button
              key={ex.label}
              type="button"
              className="chip"
              onClick={() => {
                setInput(ex.input);
                void run(ex.input);
              }}
            >
              {ex.label}
            </button>
          ))}
        </div>
      )}

      {steps.length > 0 && (
        <ul className="activity">
          {steps.map((st) => (
            <li key={st.id} className={st.status}>
              <span className="icon">{st.status === "running" ? "◌" : st.status === "done" ? "✓" : "✕"}</span>
              {st.label}
              {st.ms != null && (
                <span className="ms"> · {st.ms < 1000 ? `${st.ms}ms` : `${(st.ms / 1000).toFixed(1)}s`}</span>
              )}
            </li>
          ))}
        </ul>
      )}
      <div ref={resultRef} className="task-anchor" />
      {error && <p className="error">{error}</p>}
      {result && (
        <div className="task-result">
          {result.output ? (
            <dl>
              {fields.map((k) => (
                <div key={k}>
                  <dt>{task.fieldLabels?.[k] ?? humanise(k)}</dt>
                  <dd>
                    <Value value={result.output![k]} labels={task.fieldLabels} />
                  </dd>
                </div>
              ))}
            </dl>
          ) : (
            <p className="error">
              No valid result ({result.stopReason}){result.issues.length > 0 && <>: {result.issues.join("; ")}</>}
            </p>
          )}
          <p className="meta">
            {result.model} · {(result.latencyMs / 1000).toFixed(1)}s · {result.iterations} step
            {result.iterations === 1 ? "" : "s"}
            {result.toolCalls.length > 0 && (
              <> · {[...new Set(result.toolCalls.map((t) => t.name))].join(", ")}</>
            )} · {result.usage.promptTokens + result.usage.completionTokens} tokens{cost && <> · {cost}</>}
          </p>
          <TaskWorkings calls={result.toolCalls} />
          {result.output && (
            <details>
              <summary>JSON</summary>
              <pre>{JSON.stringify(result.output, null, 2)}</pre>
            </details>
          )}
        </div>
      )}
    </div>
  );
}
