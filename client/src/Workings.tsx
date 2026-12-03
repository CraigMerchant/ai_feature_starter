import type { AskResponse, StepDetail, ToolCallDetail } from "./api";

// "How it worked": what the agent did for one answer, step by step. The same
// information as the trace in LangSmith, for people who'll never open it.

const secs = (ms?: number) => (ms == null ? "" : ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`);
const usd = (x: number | null) => (x == null ? null : `$${x.toFixed(x < 0.01 ? 5 : 3)}`);

/** Pretty JSON, or the text as it is if it isn't JSON (e.g. cut short). */
function pretty(v: unknown): string {
  if (typeof v !== "string") return JSON.stringify(v, null, 2);
  try {
    return JSON.stringify(JSON.parse(v), null, 2);
  } catch {
    return v;
  }
}

function ToolCall({ call }: { call: ToolCallDetail }) {
  const args = call.args && typeof call.args === "object" && Object.keys(call.args).length ? call.args : null;
  return (
    <li className={`w-tool${call.error ? " error" : ""}`}>
      <div className="w-line">
        <span className="w-icon">{call.error ? "✕" : "→"}</span>
        <code>{call.name}</code>
        {call.ms != null && <span className="w-meta">{secs(call.ms)}</span>}
      </div>
      {args && <pre className="w-args">{pretty(args)}</pre>}
      {call.error && <p className="w-error">{call.error}</p>}
      {call.output && !call.error && (
        <details>
          <summary>Result</summary>
          <pre>{pretty(call.output)}</pre>
        </details>
      )}
    </li>
  );
}

function Step({ step, calls }: { step: StepDetail; calls: ToolCallDetail[] }) {
  const cost = usd(step.costUsd);
  return (
    <li className="w-step">
      <div className="w-line">
        <span className="w-icon">◆</span>
        <strong>Step {step.step}</strong>
        <span className="w-meta">
          model call · {secs(step.ms)} · {step.promptTokens.toLocaleString()} in /{" "}
          {step.completionTokens.toLocaleString()} out tokens{cost && ` · ${cost}`}
        </span>
      </div>
      {calls.length > 0 ? (
        <ul className="w-tools">
          {calls.map((c, i) => (
            <ToolCall key={i} call={c} />
          ))}
        </ul>
      ) : (
        <p className="w-note">Wrote the answer.</p>
      )}
    </li>
  );
}

/** The panel under a chat answer. */
export function AnswerWorkings({ result }: { result: AskResponse }) {
  const steps = result.steps ?? [];
  if (!steps.length && !result.guard) return null;
  const tools = result.toolCalls.length;
  return (
    <details className="workings">
      <summary>
        How it worked · {steps.length} model step{steps.length === 1 ? "" : "s"} · {tools} tool call
        {tools === 1 ? "" : "s"}
      </summary>
      <ol className="w-steps">
        {result.guard && (
          <li className="w-step">
            <div className="w-line">
              <span className="w-icon">{result.guard.verdict === "on_topic" ? "✓" : "✕"}</span>
              <strong>Topic check</strong>
              <span className="w-meta">
                {result.guard.verdict.replace("_", " ")} · {secs(result.guard.ms)}, alongside step 1
              </span>
            </div>
            <p className="w-note">{result.guard.reason}</p>
          </li>
        )}
        {steps.map((s) => (
          <Step key={s.step} step={s} calls={result.toolCalls.filter((c) => c.step === s.step)} />
        ))}
      </ol>
      {result.retrieved?.length > 0 && <p className="w-note">Documents found: {result.retrieved.join(", ")}</p>}
      {result.actions?.length > 0 && (
        <p className="w-note">
          {result.actions.length} action{result.actions.length === 1 ? "" : "s"} proposed, waiting for approval: nothing
          ran until you clicked Approve.
        </p>
      )}
      <p className="w-note">
        The model only chooses tools and their arguments; the tools are code. Total:{" "}
        {(result.usage.promptTokens + result.usage.completionTokens).toLocaleString()} tokens
        {usd(result.usage.costUsd) && `, ${usd(result.usage.costUsd)}`}, {secs(result.latencyMs)}.
      </p>
    </details>
  );
}

/** The panel under a task's result. */
export function TaskWorkings({ calls }: { calls: ToolCallDetail[] }) {
  if (!calls.length) return null;
  return (
    <details className="workings">
      <summary>
        How it worked · {calls.length} tool call{calls.length === 1 ? "" : "s"}
      </summary>
      <ul className="w-tools">
        {calls.map((c, i) => (
          <ToolCall key={i} call={c} />
        ))}
      </ul>
      <p className="w-note">
        The model gives its result by calling <code>submit_result</code>, which checks it against the schema. Look-ups
        are code, so their facts come from the data.
      </p>
    </details>
  );
}
