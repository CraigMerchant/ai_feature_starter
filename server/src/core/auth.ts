import { AsyncLocalStorage } from "node:async_hooks";
import { createHmac, createPublicKey, timingSafeEqual, verify, type JsonWebKey, type KeyObject } from "node:crypto";
import { fetchJson } from "./http.js";

// Who's asking. Two modes (AUTH):
//
// - none (the default, and the demo): nobody signs in, and every request acts
//   as the domain's fixed demo user (Domain.demoUser), e.g. the made-up
//   employee in helpdesk.
// - jwt: every API request needs `Authorization: Bearer <token>`, from your
//   identity provider (Microsoft Entra ID, Auth0, Okta, Keycloak, Cognito…).
//   Tokens are checked here, with no extra packages: the signature (RS256 or
//   ES256 against the provider's published keys, or HS256 with a shared
//   secret), expiry, issuer and audience.
//
// The user is passed to the agent, which runs everything for that question as
// them: tools read currentUser(), never an id from the model, and actions can
// only be approved by the user they were proposed for.

export interface User {
  id: string;
  name: string;
  email?: string;
  /** For tools that need a role (Tool.roles). */
  roles: string[];
  /** True for the fixed demo user, when nobody signs in. */
  demo: boolean;
  /** Every claim in the token, for a domain that needs more, e.g. an employee number. */
  claims?: Record<string, unknown>;
}

export type DemoUser = Pick<User, "id" | "name"> & { email?: string; roles?: string[] };

const DEFAULT_DEMO_USER: DemoUser = { id: "demo", name: "Demo user" };

export const authMode = () => ((process.env.AUTH ?? "none").trim().toLowerCase() === "jwt" ? "jwt" : "none");

/** The fixed user every request acts as when nobody signs in. */
export const demoUser = (d?: DemoUser): User => ({ roles: [], ...(d ?? DEFAULT_DEMO_USER), demo: true });

// --- The user for the code running now ---

const store = new AsyncLocalStorage<User>();

/** Runs fn as a user: currentUser() returns them anywhere inside, including in tools. */
export const runAs = <T>(user: User, fn: () => T): T => store.run(user, fn);

/** The user the current question is for. Outside a question (a script, a test), the default demo user. */
export const currentUser = (): User => store.getStore() ?? demoUser();

/** Whether a user may use something that needs any of these roles. */
export const hasRole = (user: User, roles?: string[]) => !roles?.length || roles.some((r) => user.roles.includes(r));

// --- Checking tokens ---

export class AuthError extends Error {}

const b64url = (s: string) => Buffer.from(s, "base64url");
const claimAt = (claims: Record<string, unknown>, path: string): unknown =>
  path
    .split(".")
    .reduce<unknown>((v, k) => (v && typeof v === "object" ? (v as Record<string, unknown>)[k] : undefined), claims);

interface Jwks {
  keys: (JsonWebKey & { kid?: string; alg?: string })[];
}

/** The provider's signing keys, from AUTH_JWKS_URL or the issuer's OpenID configuration. Cached for an hour. */
async function signingKey(kid: string | undefined): Promise<KeyObject> {
  let url = process.env.AUTH_JWKS_URL?.trim();
  const issuer = process.env.AUTH_ISSUER?.trim();
  if (!url && issuer) {
    const discovery = await fetchJson<{ jwks_uri: string }>(
      `${issuer.replace(/\/$/, "")}/.well-known/openid-configuration`,
      { service: "The identity provider", cacheTtlMs: 60 * 60_000 },
    );
    url = discovery.data.jwks_uri;
  }
  if (!url) throw new AuthError("AUTH=jwt needs AUTH_JWT_SECRET, AUTH_JWKS_URL or AUTH_ISSUER");
  const { data } = await fetchJson<Jwks>(url, { service: "The identity provider", cacheTtlMs: 60 * 60_000 });
  const jwk = data.keys.find((k) => (kid ? k.kid === kid : true));
  if (!jwk) throw new AuthError("The token was signed with a key the provider doesn't publish");
  return createPublicKey({ key: jwk, format: "jwk" });
}

/** Checks a token and returns its claims. Throws AuthError if it isn't valid. */
export async function verifyToken(token: string, now = Date.now()): Promise<Record<string, unknown>> {
  const parts = token.split(".");
  if (parts.length !== 3) throw new AuthError("Not a JWT");
  const [h, p, s] = parts;
  let header: { alg?: string; kid?: string };
  let claims: Record<string, unknown>;
  try {
    header = JSON.parse(b64url(h).toString("utf8"));
    claims = JSON.parse(b64url(p).toString("utf8"));
  } catch {
    throw new AuthError("The token can't be read");
  }
  const data = Buffer.from(`${h}.${p}`);
  const signature = b64url(s);
  const secret = process.env.AUTH_JWT_SECRET?.trim();

  // Only the algorithm the setup expects: never "none", and never HS256 against a public key.
  if (secret) {
    if (header.alg !== "HS256") throw new AuthError(`Expected an HS256 token, not ${header.alg}`);
    const expected = createHmac("sha256", secret).update(data).digest();
    if (expected.length !== signature.length || !timingSafeEqual(expected, signature))
      throw new AuthError("Bad signature");
  } else {
    if (header.alg !== "RS256" && header.alg !== "ES256") throw new AuthError(`Unsupported algorithm ${header.alg}`);
    const key = await signingKey(header.kid);
    const ok = verify("sha256", data, header.alg === "ES256" ? { key, dsaEncoding: "ieee-p1363" } : key, signature);
    if (!ok) throw new AuthError("Bad signature");
  }

  const seconds = now / 1000;
  const leeway = 60;
  if (typeof claims.exp !== "number" || claims.exp + leeway < seconds) throw new AuthError("The token has expired");
  if (typeof claims.nbf === "number" && claims.nbf - leeway > seconds) throw new AuthError("The token isn't valid yet");
  const issuer = process.env.AUTH_ISSUER?.trim();
  if (issuer && claims.iss !== issuer && claims.iss !== issuer.replace(/\/$/, "")) throw new AuthError("Wrong issuer");
  const audience = process.env.AUTH_AUDIENCE?.trim();
  if (audience) {
    const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (!aud.includes(audience)) throw new AuthError("Wrong audience");
  }
  return claims;
}

/** The user a token's claims describe. Which claims hold what is configurable (AUTH_*_CLAIM). */
export function userFromClaims(claims: Record<string, unknown>): User {
  const id = claimAt(claims, process.env.AUTH_USER_CLAIM?.trim() || "sub");
  if (typeof id !== "string" || !id) throw new AuthError("The token has no user id");
  const name = claimAt(claims, process.env.AUTH_NAME_CLAIM?.trim() || "name");
  const email = claimAt(claims, "email") ?? claimAt(claims, "preferred_username");
  const roles = claimAt(claims, process.env.AUTH_ROLES_CLAIM?.trim() || "roles");
  return {
    id,
    name: typeof name === "string" ? name : id,
    ...(typeof email === "string" && email.includes("@") && { email }),
    roles: Array.isArray(roles) ? roles.map(String) : typeof roles === "string" ? roles.split(/[ ,]+/) : [],
    demo: false,
    claims,
  };
}

/** The user for a request's Authorization header, or null when AUTH=none. Throws AuthError when AUTH=jwt and it's missing or invalid. */
export async function authenticate(authorization: string | undefined): Promise<User | null> {
  if (authMode() === "none") return null;
  const token = authorization?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!token) throw new AuthError("Sign in first: no token");
  return userFromClaims(await verifyToken(token.trim()));
}
