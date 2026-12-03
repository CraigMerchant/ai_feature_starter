import { useEffect, useRef, useState } from "react";
import { ApiError, runTask, type TaskInfo, type TaskResponse } from "./api";
import { TaskWorkings } from "./Workings";

// A task: one input in, a typed result out (see the server's core/task.ts).
// No conversation: paste something, run it, check the fields.

const humanise = (key: string) =>
  key
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/_/g, " ")
    .replace(/^./, (c) => c.toUpperCase());

function Value({ value }: { value: unknown }) {
  if (value === null || value === undefined || (Array.isArray(value) && !value.length)) {
    return <span className="none">—</span>;
  }
  if (typeof value === "boolean") return <>{value ? "Yes" : "No"}</>;
  if (Array.isArray(value)) {
    return (
      <ul>
        {value.map((v, i) => (
          <li key={i}>{typeof v === "string" ? v : JSON.stringify(v)}</li>
        ))}
      </ul>
    );
  }
  if (typeof value === "object") return <code>{JSON.stringify(value)}</code>;
  return <>{String(value)}</>;
}

export default function TaskView({ task, model }: { task: TaskInfo; model?: string }) {
  const [input, setInput] = useState("");
  const [pending, setPending] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [result, setResult] = useState<TaskResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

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
    abortRef.current = new AbortController();
    try {
      setResult(await runTask(task.id, text, model, abortRef.current.signal));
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

      {error && <p className="error">{error}</p>}
      {result && (
        <div className="task-result">
          {result.output ? (
            <dl>
              {fields.map((k) => (
                <div key={k}>
                  <dt>{task.fieldLabels?.[k] ?? humanise(k)}</dt>
                  <dd>
                    <Value value={result.output![k]} />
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
