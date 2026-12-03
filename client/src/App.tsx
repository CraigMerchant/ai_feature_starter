import { useEffect, useRef, useState, type FormEvent } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  ApiError,
  askStream,
  decideAction,
  getConfig,
  sendFeedback,
  getDomains,
  pageDomain,
  type AppConfig,
  type AskResponse,
  type DomainList,
  type ProposedAction,
  type StreamEvent,
} from "./api";
import TaskView from "./Task";
import Tour from "./Tour";
import { AnswerWorkings } from "./Workings";

/** Which tab is open: "chat", or a task's id. In the address as ?view=, so a link can open a task. */
const initialView = new URLSearchParams(window.location.search).get("view") ?? "chat";
/** A question to ask straight away, from the tour's "Try" links (?ask=). Removed from the address once asked. */
const initialAsk = new URLSearchParams(window.location.search).get("ask");

interface Activity {
  id: string;
  label: string;
  status: "running" | "done" | "error";
  ms?: number;
}

interface Entry {
  id: number;
  question: string;
  /** The answer so far, while it streams in. */
  draft: string;
  activity: Activity[];
  result?: AskResponse;
  error?: string;
}

// "search_parks" -> "Search parks", for tools without a label.
const humanise = (name: string) => name.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());

/** Applies one stream event to an entry. */
function applyEvent(entry: Entry, event: StreamEvent): Entry {
  switch (event.type) {
    case "text":
      return { ...entry, draft: entry.draft + event.delta };
    case "text_discard":
      return { ...entry, draft: "" };
    case "tool_start":
      return {
        ...entry,
        activity: [...entry.activity, { id: event.id, label: event.label ?? humanise(event.name), status: "running" }],
      };
    case "tool_end":
      return {
        ...entry,
        activity: entry.activity.map((a) =>
          a.id === event.id ? { ...a, status: event.error ? "error" : "done", ms: event.ms } : a,
        ),
      };
    case "done":
      return { ...entry, result: event.result, draft: "" };
    default:
      return entry;
  }
}

export default function App() {
  const [question, setQuestion] = useState("");
  const [appConfig, setAppConfig] = useState<AppConfig | null>(null);
  const [configError, setConfigError] = useState<string | null>(null);
  const [domainList, setDomainList] = useState<DomainList | null>(null);
  const [domainsLoaded, setDomainsLoaded] = useState(false);
  const askedRef = useRef(false);
  const [model, setModel] = useState("");
  const [entries, setEntries] = useState<Entry[]>([]);
  const [view, setView] = useState(initialView);
  const [pending, setPending] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const abortRef = useRef<AbortController | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);

  // Keep the newest message in view as it streams in.
  useEffect(() => {
    if (entries.length) endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [entries]);

  useEffect(() => {
    getConfig()
      .then((c) => {
        setAppConfig(c);
        setModel(c.defaultModel);
        document.title = c.title.replace(/^\P{L}+/u, "");
      })
      .catch((err) => setConfigError(err instanceof ApiError ? err.message : "Can't load the app's settings."));
    // A demo server hosts several domains; offer a switcher only then.
    getDomains()
      .then(setDomainList)
      .catch(() => setDomainList(null))
      .finally(() => setDomainsLoaded(true));
  }, []);

  // A "Try" link from the tour: ask its question once the domain has loaded.
  useEffect(() => {
    if (!appConfig || !initialAsk || askedRef.current) return;
    askedRef.current = true;
    const url = new URL(window.location.href);
    url.searchParams.delete("ask");
    window.history.replaceState(null, "", url);
    void submit(initialAsk);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [appConfig]);

  useEffect(() => {
    if (!pending) return;
    const started = Date.now();
    const timer = setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 250);
    return () => clearInterval(timer);
  }, [pending]);

  async function submit(text: string) {
    const q = text.trim();
    if (!q || pending) return;
    const id = Date.now();
    // Earlier answered turns, oldest first, with the signatures the API gave them.
    const history = entries
      .filter((e) => e.result?.signature)
      .map((e) => ({ question: e.question, answer: e.result!.answer, signature: e.result!.signature }));
    setEntries((prev) => [...prev, { id, question: q, draft: "", activity: [] }]);
    setQuestion("");
    setPending(true);
    setElapsed(0);
    abortRef.current = new AbortController();
    try {
      await askStream(
        q,
        { model: model || undefined, history },
        (event) => setEntries((prev) => prev.map((e) => (e.id === id ? applyEvent(e, event) : e))),
        abortRef.current.signal,
      );
    } catch (err) {
      const error = abortRef.current?.signal.aborted
        ? "Cancelled."
        : err instanceof ApiError
          ? err.message
          : "Something went wrong.";
      setEntries((prev) => prev.map((e) => (e.id === id ? { ...e, error } : e)));
    } finally {
      setPending(false);
      abortRef.current = null;
    }
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    void submit(question);
  }

  // A demo server with several examples starts on the tour, unless the address picks one.
  const severalDomains = (domainList?.domains.length ?? 0) > 1;
  if (!pageDomain && !domainsLoaded) return null;
  if (!pageDomain && severalDomains && domainList) return <Tour list={domainList} />;

  return (
    <div className="page">
      <header>
        {severalDomains && (
          <a className="back" href={window.location.pathname}>
            ← All examples
          </a>
        )}
        {domainList && domainList.domains.length > 1 && appConfig && (
          <label className="domain-switcher">
            Example
            <select
              value={appConfig.domain}
              onChange={(e) => {
                // A new page load, so the address is a link to this example.
                const url = new URL(window.location.href);
                url.searchParams.set("domain", e.target.value);
                window.location.assign(url);
              }}
            >
              {domainList.domains.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.title}
                </option>
              ))}
            </select>
          </label>
        )}
        <h1>{appConfig?.title ?? "\u00a0"}</h1>
        {appConfig?.user && (
          <p className="signed-in">
            Signed in as <strong>{appConfig.user.name}</strong>
            {appConfig.user.demo && " (a made-up demo user)"}
          </p>
        )}
        <div className="subtitle">
          {appConfig && (
            <Markdown components={{ a: (props) => <a {...props} target="_blank" rel="noreferrer" /> }}>
              {appConfig.subtitle}
            </Markdown>
          )}
          {configError && <p className="error">{configError}</p>}
        </div>
        {appConfig && appConfig.tasks.length > 0 && (
          <nav className="tabs">
            {[{ id: "chat", name: "Ask" }, ...appConfig.tasks].map((t) => (
              <button
                key={t.id}
                type="button"
                className={view === t.id ? "tab active" : "tab"}
                onClick={() => {
                  setView(t.id);
                  const url = new URL(window.location.href);
                  if (t.id === "chat") url.searchParams.delete("view");
                  else url.searchParams.set("view", t.id);
                  window.history.replaceState(null, "", url);
                }}
              >
                {t.name}
              </button>
            ))}
          </nav>
        )}
      </header>

      {(() => {
        const task = appConfig?.tasks.find((t) => t.id === view);
        return task ? <TaskView key={task.id} task={task} model={model || undefined} /> : null;
      })()}
      {(view === "chat" || !appConfig?.tasks.some((t) => t.id === view)) && (
        <>
          <ol className="entries">
            {entries.map((entry) => (
              <li key={entry.id} className="entry">
                <p className="question">{entry.question}</p>
                <ActivityList activity={entry.activity} />
                {entry.result ? (
                  <Answer
                    result={entry.result}
                    question={entry.question}
                    canRate={Boolean(appConfig?.feedback)}
                    onTurnUpdated={(turn) =>
                      setEntries((prev) =>
                        prev.map((e) =>
                          e.id === entry.id && e.result
                            ? {
                                ...e,
                                result: { ...e.result, ...turn, ratedAnswer: e.result.ratedAnswer ?? e.result.answer },
                              }
                            : e,
                        ),
                      )
                    }
                  />
                ) : entry.error ? (
                  <p className="error">{entry.error}</p>
                ) : entry.draft ? (
                  <div className="answer streaming">
                    <MarkdownAnswer text={entry.draft} />
                  </div>
                ) : (
                  <p className="thinking">
                    {entry.activity.length ? "Working it out…" : "Thinking…"} {elapsed}s
                  </p>
                )}
              </li>
            ))}
          </ol>
          <div ref={endRef} />
          <form className="ask" onSubmit={onSubmit}>
            <textarea
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void submit(question);
                }
              }}
              placeholder={entries.length ? "Ask a follow-up…" : appConfig?.placeholder}
              maxLength={500}
              rows={2}
              disabled={pending}
            />
            <div className="controls">
              {appConfig && appConfig.models.length > 0 && (
                <label>
                  Model
                  <select value={model} onChange={(e) => setModel(e.target.value)} disabled={pending}>
                    {appConfig.models.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {entries.length > 0 && !pending && (
                <button type="button" className="secondary" onClick={() => setEntries([])}>
                  New conversation
                </button>
              )}
              {pending ? (
                <button type="button" className="secondary" onClick={() => abortRef.current?.abort()}>
                  Cancel
                </button>
              ) : (
                <button type="submit" disabled={question.trim().length < 3}>
                  Ask
                </button>
              )}
            </div>
          </form>
          {appConfig?.notice && <p className="notice">{appConfig.notice}</p>}

          {entries.length === 0 && appConfig && (
            <div className="examples">
              {appConfig.examples.map((ex) => (
                <button key={ex} type="button" className="chip" onClick={() => void submit(ex)}>
                  {ex}
                </button>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}

function MarkdownAnswer({ text }: { text: string }) {
  return (
    <Markdown
      remarkPlugins={[remarkGfm]}
      components={{ a: (props) => <a {...props} target="_blank" rel="noreferrer" /> }}
    >
      {text}
    </Markdown>
  );
}

function ActivityList({ activity }: { activity: Activity[] }) {
  if (!activity.length) return null;
  return (
    <ul className="activity">
      {activity.map((a) => (
        <li key={a.id} className={a.status}>
          <span className="icon">{a.status === "running" ? "◌" : a.status === "done" ? "✓" : "✕"}</span>
          {a.label}
          {a.ms != null && <span className="ms"> · {a.ms < 1000 ? `${a.ms}ms` : `${(a.ms / 1000).toFixed(1)}s`}</span>}
        </li>
      ))}
    </ul>
  );
}

/** Thumbs up or down on one answer, with an optional comment on a thumbs down. */
function Rating({ question, result }: { question: string; result: AskResponse }) {
  const [state, setState] = useState<"idle" | "commenting" | "sending" | "sent" | "failed">("idle");
  const [comment, setComment] = useState("");

  async function send(score: 0 | 1, text?: string) {
    setState("sending");
    try {
      await sendFeedback(question, result, score, text);
      setState("sent");
    } catch {
      setState("failed");
    }
  }

  if (state === "sent") return <p className="rating done">Thanks for the feedback.</p>;
  if (state === "commenting") {
    return (
      <form
        className="rating comment"
        onSubmit={(e) => {
          e.preventDefault();
          void send(0, comment);
        }}
      >
        <input
          autoFocus
          value={comment}
          onChange={(e) => setComment(e.target.value)}
          maxLength={1000}
          placeholder="What was wrong? (optional)"
        />
        <button type="submit">Send</button>
      </form>
    );
  }
  return (
    <div className="rating">
      <button
        type="button"
        className="thumb"
        aria-label="Good answer"
        disabled={state === "sending"}
        onClick={() => void send(1)}
      >
        👍
      </button>
      <button
        type="button"
        className="thumb"
        aria-label="Bad answer"
        disabled={state === "sending"}
        onClick={() => setState("commenting")}
      >
        👎
      </button>
      {state === "failed" && <span className="warn">Couldn't send that. Try again?</span>}
    </div>
  );
}

/**
 * An action the assistant proposed: what it will do, and Approve and Cancel.
 * Nothing happens until the person clicks Approve.
 */
function ActionCard({
  action,
  question,
  result,
  onTurnUpdated,
}: {
  action: ProposedAction;
  question: string;
  result: AskResponse;
  onTurnUpdated: (turn: { answer: string; signature: string }) => void;
}) {
  const [state, setState] = useState<
    | { s: "waiting" }
    | { s: "sending"; approve: boolean }
    | { s: "done"; message: string }
    | { s: "cancelled" }
    | { s: "failed"; error: string }
  >({ s: "waiting" });

  async function decide(approve: boolean) {
    setState({ s: "sending", approve });
    try {
      const outcome = await decideAction(action, approve, {
        question,
        answer: result.answer,
        signature: result.signature,
      });
      if (outcome.status === "failed") return setState({ s: "failed", error: outcome.error });
      if (outcome.turn) onTurnUpdated(outcome.turn);
      setState(outcome.status === "done" ? { s: "done", message: outcome.message } : { s: "cancelled" });
    } catch (err) {
      setState({ s: "failed", error: err instanceof ApiError ? err.message : "Something went wrong." });
    }
  }

  const details = Object.entries(action.details);
  return (
    <div className={`action-card ${state.s}`}>
      <p className="action-title">{action.title}</p>
      {details.length > 0 && (
        <dl>
          {details.map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      )}
      {state.s === "done" ? (
        <p className="action-status">✓ {state.message}</p>
      ) : state.s === "cancelled" ? (
        <p className="action-status">Cancelled. Nothing was done.</p>
      ) : state.s === "failed" ? (
        <p className="action-status error">{state.error}</p>
      ) : (
        <div className="action-buttons">
          <button type="button" disabled={state.s === "sending"} onClick={() => void decide(true)}>
            {state.s === "sending" && state.approve ? "Approving…" : "Approve"}
          </button>
          <button
            type="button"
            className="secondary"
            disabled={state.s === "sending"}
            onClick={() => void decide(false)}
          >
            Cancel
          </button>
          <span className="action-note">Nothing happens until you approve.</span>
        </div>
      )}
    </div>
  );
}

function Answer({
  result,
  question,
  canRate,
  onTurnUpdated,
}: {
  result: AskResponse;
  question: string;
  canRate: boolean;
  onTurnUpdated: (turn: { answer: string; signature: string }) => void;
}) {
  const tools = [...new Set(result.toolCalls.map((t) => t.name))];
  const cost = result.usage.costUsd === null ? null : `$${result.usage.costUsd.toFixed(4)}`;
  return (
    <>
      <div className="answer">
        <MarkdownAnswer text={result.answer} />
      </div>
      {result.actions?.map((a) => (
        <ActionCard key={a.id} action={a} question={question} result={result} onTurnUpdated={onTurnUpdated} />
      ))}
      <p className="meta">
        {result.model} · {(result.latencyMs / 1000).toFixed(1)}s · {result.iterations} step
        {result.iterations === 1 ? "" : "s"}
        {tools.length > 0 && <> · {tools.join(", ")}</>} · {result.usage.promptTokens + result.usage.completionTokens}{" "}
        tokens{cost && <> · {cost}</>}
        {result.stopReason === "off_topic" ? (
          <> · outside this assistant's scope</>
        ) : (
          result.stopReason !== "answered" && <span className="warn"> · stopped: {result.stopReason}</span>
        )}
      </p>
      <AnswerWorkings result={result} />
      {canRate && result.feedback && result.stopReason !== "off_topic" && (
        <Rating question={question} result={result} />
      )}
    </>
  );
}
