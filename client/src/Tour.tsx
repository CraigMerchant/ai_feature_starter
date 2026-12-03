import { useEffect } from "react";
import type { DomainList } from "./api";

// The demo's start page: every example the server hosts, what each one shows,
// and a couple of things to try. Shown when the server hosts several domains
// (DOMAINS) and the address doesn't pick one.

const TITLE = import.meta.env.VITE_DEMO_TITLE || "AI Feature Starter";
const REPO_URL = import.meta.env.VITE_REPO_URL as string | undefined;

/** A link to this page with some query parameters. */
const linkTo = (params: Record<string, string>) => {
  const url = new URL(window.location.href);
  url.search = new URLSearchParams(params).toString();
  return url.toString();
};

export default function Tour({ list }: { list: DomainList }) {
  // After every render, since the app may set the title from the default domain's settings meanwhile.
  useEffect(() => {
    document.title = TITLE;
  });
  return (
    <div className="page tour">
      <header>
        <h1>{TITLE}</h1>
        <div className="subtitle">
          <p>
            Worked examples of AI features in real apps, each showing a pattern that comes up in client projects. They
            run on open-source models, every answer is traced, and under each one, <strong>How it worked</strong> shows
            what the AI did, step by step.
          </p>
          {REPO_URL && (
            <p>
              <a href={REPO_URL} target="_blank" rel="noreferrer">
                See the code
              </a>
            </p>
          )}
        </div>
      </header>
      <ul className="tour-grid">
        {list.domains.map((d) => (
          <li key={d.id} className="tour-card">
            <a className="tour-title" href={linkTo({ domain: d.id })}>
              {d.title}
            </a>
            {d.pattern && <p className="tour-pattern">{d.pattern}</p>}
            <div className="tour-try">
              <span>Try</span>
              {d.tasks.map((t) => (
                <a key={t.id} className="chip" href={linkTo({ domain: d.id, view: t.id })}>
                  {t.name}
                </a>
              ))}
              {d.examples.map((q) => (
                <a key={q} className="chip" href={linkTo({ domain: d.id, ask: q })}>
                  {q}
                </a>
              ))}
            </div>
          </li>
        ))}
      </ul>
      <p className="notice">Everything here is made up, apart from the public theme park and weather data.</p>
    </div>
  );
}
