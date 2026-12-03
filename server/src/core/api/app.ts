import cors from "cors";
import express, { type ErrorRequestHandler } from "express";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { ipKeyGenerator, rateLimit } from "express-rate-limit";
import { AuthError, authenticate, type User } from "../auth.js";
import { config } from "../config.js";
import { createRoutes, type HostedDomain } from "./routes.js";

/** The HTTP API for one or more domains: CORS, rate limit, routes and error handling. */
export function createApp(hosted: HostedDomain[]) {
  if (!hosted.length) throw new Error("createApp needs at least one domain");
  const app = express();
  // Behind a platform's proxy, read the visitor's IP from X-Forwarded-For (TRUST_PROXY).
  app.set("trust proxy", config.trustProxy());

  // Before everything else, so preflight and error responses carry CORS headers too.
  app.use(cors({ origin: config.corsOrigins }));
  app.use(express.json({ limit: "10kb" }));
  // An API isn't something to show in search results.
  app.use((_req, res, next) => {
    res.set("X-Robots-Tag", "noindex, nofollow");
    next();
  });

  app.get("/health", (_req, res) => {
    res.json({ status: "ok", domains: hosted.map((h) => h.domain.id), uptime: process.uptime() });
  });

  // Sign-in (AUTH=jwt): every API request needs a valid token. With AUTH=none,
  // nobody signs in, and requests act as the domain's demo user.
  app.use("/api", async (req, res, next) => {
    try {
      const user = await authenticate(req.headers.authorization);
      if (user) (req as typeof req & { user?: User }).user = user;
      next();
    } catch (err) {
      if (!(err instanceof AuthError)) return next(err);
      res.status(401).set("WWW-Authenticate", "Bearer").json({ error: err.message, code: "unauthorized" });
    }
  });
  // Limits are per signed-in user, or per IP address when nobody signs in.
  const keyGenerator = (req: express.Request) => {
    const user = (req as express.Request & { user?: User }).user;
    return user ? `user:${user.id}` : ipKeyGenerator(req.ip ?? "");
  };

  // One limit for everything that calls a model: questions and tasks share it.
  app.use(
    ["/api/ask", "/api/tasks"],
    rateLimit({
      windowMs: 15 * 60 * 1000,
      limit: config.rateLimit,
      keyGenerator,
      standardHeaders: "draft-8",
      legacyHeaders: false,
      message: { error: "Too many requests. Try again in a few minutes.", code: "rate_limited" },
    }),
  );
  // Feedback is cheap, but still limited, so it can't be used to flood the traces.
  app.use(
    "/api/feedback",
    rateLimit({
      windowMs: 15 * 60 * 1000,
      limit: config.rateLimit * 3,
      keyGenerator,
      standardHeaders: "draft-8",
      legacyHeaders: false,
      message: { error: "Too much feedback. Try again in a few minutes.", code: "rate_limited" },
    }),
  );
  app.use(
    "/api/actions",
    rateLimit({
      windowMs: 15 * 60 * 1000,
      limit: config.rateLimit,
      keyGenerator,
      standardHeaders: "draft-8",
      legacyHeaders: false,
      message: { error: "Too many requests. Try again in a few minutes.", code: "rate_limited" },
    }),
  );
  app.use("/api", createRoutes(hosted));

  // In a container, the API serves the built web app as well (WEB_DIR).
  const webDir = config.webDir();
  if (webDir) {
    const dir = resolve(webDir);
    if (!existsSync(`${dir}/index.html`)) throw new Error(`WEB_DIR has no index.html: ${dir}`);
    app.use(express.static(dir, { maxAge: "1h", index: "index.html" }));
  }

  app.use((_req, res) => {
    res.status(404).json({ error: "Not found", code: "not_found" });
  });

  const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
    console.error(err);
    // OpenRouter errors carry an HTTP status; anything else is a 500.
    const upstream = typeof err?.status === "number" && err.status >= 400;
    res.status(upstream ? 502 : 500).json({
      error: upstream
        ? "The model provider returned an error. Try again or pick another model."
        : "Something went wrong.",
      code: upstream ? "upstream_error" : "internal_error",
    });
  };
  app.use(errorHandler);

  return app;
}
