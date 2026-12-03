import assert from "node:assert/strict";
import { createHmac, generateKeyPairSync, sign } from "node:crypto";
import http from "node:http";
import { after, describe, it } from "node:test";

Object.assign(process.env, { MODEL: "fake-model", TRACING: "none" });
const { authenticate, verifyToken, userFromClaims, AuthError } = await import("../src/core/auth.js");

const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
const now = () => Math.floor(Date.now() / 1000);
const claims = (extra: Record<string, unknown> = {}) => ({
  sub: "u-1",
  name: "Ada Lovelace",
  email: "ada@example.com",
  roles: ["office"],
  iss: "https://id.example.com",
  aud: "ai-feature-starter",
  exp: now() + 600,
  ...extra,
});
const hs256 = (payload: unknown, secret = "test-secret", alg = "HS256") => {
  const data = `${b64({ alg, typ: "JWT" })}.${b64(payload)}`;
  return `${data}.${createHmac("sha256", secret).update(data).digest("base64url")}`;
};
const withEnv = async (env: Record<string, string | undefined>, fn: () => Promise<void>) => {
  const before = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(env)) v === undefined ? delete process.env[k] : (process.env[k] = v);
  try {
    await fn();
  } finally {
    for (const [k, v] of Object.entries(before)) v === undefined ? delete process.env[k] : (process.env[k] = v);
  }
};
const HS = {
  AUTH: "jwt",
  AUTH_JWT_SECRET: "test-secret",
  AUTH_ISSUER: "https://id.example.com",
  AUTH_AUDIENCE: "ai-feature-starter",
};

// A fake identity provider publishing an RSA key and an EC key.
const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
const ec = generateKeyPairSync("ec", { namedCurve: "P-256" });
const jwks = {
  keys: [
    { ...rsa.publicKey.export({ format: "jwk" }), kid: "rsa-1", alg: "RS256" },
    { ...ec.publicKey.export({ format: "jwk" }), kid: "ec-1", alg: "ES256" },
  ],
};
const idp = http.createServer((_req, res) =>
  res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(jwks)),
);
await new Promise<void>((r) => idp.listen(0, "127.0.0.1", r));
after(() => idp.close());
const JWKS = {
  AUTH: "jwt",
  AUTH_JWT_SECRET: undefined,
  AUTH_JWKS_URL: `http://127.0.0.1:${(idp.address() as { port: number }).port}/jwks`,
  AUTH_ISSUER: undefined,
  AUTH_AUDIENCE: "ai-feature-starter",
};
const signed = (alg: "RS256" | "ES256", kid: string, payload: unknown) => {
  const data = `${b64({ alg, kid, typ: "JWT" })}.${b64(payload)}`;
  const key = alg === "RS256" ? rsa.privateKey : { key: ec.privateKey, dsaEncoding: "ieee-p1363" as const };
  return `${data}.${sign("sha256", Buffer.from(data), key).toString("base64url")}`;
};

describe("signing in", () => {
  it("acts as nobody in particular when AUTH=none, so the domain's demo user is used", async () => {
    await withEnv({ AUTH: undefined }, async () => assert.equal(await authenticate(undefined), null));
  });

  it("accepts a valid HS256 token and reads the user from it", async () => {
    await withEnv(HS, async () => {
      const user = await authenticate(`Bearer ${hs256(claims())}`);
      assert.deepEqual(
        [user?.id, user?.name, user?.email, user?.roles, user?.demo],
        ["u-1", "Ada Lovelace", "ada@example.com", ["office"], false],
      );
    });
  });

  it("refuses a missing, expired, tampered, wrongly addressed or unsigned token", async () => {
    await withEnv(HS, async () => {
      await assert.rejects(authenticate(undefined), AuthError);
      await assert.rejects(verifyToken(hs256(claims({ exp: now() - 3600 }))), /expired/);
      await assert.rejects(verifyToken(hs256(claims(), "another-secret")), /signature/);
      await assert.rejects(verifyToken(hs256(claims({ aud: "someone-else" }))), /audience/);
      await assert.rejects(verifyToken(hs256(claims({ iss: "https://evil.example.com" }))), /issuer/);
      const unsigned = `${b64({ alg: "none" })}.${b64(claims())}.`;
      await assert.rejects(verifyToken(unsigned), /Expected an HS256/);
      const [h, , s] = hs256(claims()).split(".");
      await assert.rejects(verifyToken(`${h}.${b64(claims({ roles: ["admin"] }))}.${s}`), /signature/);
    });
  });

  it("checks RS256 and ES256 tokens against the provider's published keys", async () => {
    await withEnv(JWKS, async () => {
      assert.equal((await authenticate(`Bearer ${signed("RS256", "rsa-1", claims())}`))?.id, "u-1");
      assert.equal((await authenticate(`Bearer ${signed("ES256", "ec-1", claims())}`))?.id, "u-1");
      await assert.rejects(verifyToken(signed("RS256", "unknown", claims())), /key/);
      // An HS256 token "signed" with the public key must never pass.
      await assert.rejects(verifyToken(hs256(claims(), JSON.stringify(jwks.keys[0]))), /Unsupported algorithm/);
    });
  });

  it("reads roles from wherever the provider puts them", async () => {
    await withEnv({ AUTH_ROLES_CLAIM: "realm_access.roles" }, async () => {
      assert.deepEqual(userFromClaims({ sub: "k", realm_access: { roles: ["office", "crew"] } }).roles, [
        "office",
        "crew",
      ]);
    });
  });
});

describe("the API with sign-in on", () => {
  it("needs a token, and answers as the token's user", async () => {
    await withEnv(HS, async () => {
      const { createApp } = await import("../src/core/api/app.js");
      const { loadDomain } = await import("../src/domains/index.js");
      const domain = await loadDomain("helpdesk");
      const server = createApp([{ domain, ask: async () => ({}) as never }]).listen(0);
      const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
      try {
        const anon = await fetch(`${base}/api/config`);
        assert.equal(anon.status, 401);
        assert.equal((await anon.json()).code, "unauthorized");
        const me = await fetch(`${base}/api/config`, { headers: { Authorization: `Bearer ${hs256(claims())}` } });
        assert.deepEqual((await me.json()).user, { id: "u-1", name: "Ada Lovelace", demo: false });
        assert.equal((await fetch(`${base}/health`)).status, 200, "the health check stays open");
      } finally {
        server.close();
      }
    });
  });
});
