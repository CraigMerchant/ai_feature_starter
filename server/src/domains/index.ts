import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import { config } from "../core/config.js";
import type { Domain } from "../core/domain.js";

// Every domain, by id. Each is loaded only when chosen, so a domain's
// dependencies (a database, an API key) are only needed when it runs.
const domains: Record<string, () => Promise<{ default: Domain }>> = {
  themeparkatlas: () => import("./themeparkatlas/index.js"),
  shop: () => import("./shop/index.js"),
  funds: () => import("./funds/index.js"),
  helpdesk: () => import("./helpdesk/index.js"),
  salesinsights: () => import("./salesinsights/index.js"),
  claims: () => import("./claims/index.js"),
  scheduling: () => import("./scheduling/index.js"),
  gym: () => import("./gym/index.js"),
};

export const domainIds = Object.keys(domains);

/**
 * Loads src/domains/<id>/.env, if there is one, so each domain keeps its own
 * settings (database URL, API keys) next to its code. A name that is already
 * set, by the shell or the main server/.env, wins: those stay the place for
 * overrides.
 */
function loadDomainEnv(id: string) {
  const path = fileURLToPath(new URL(`./${id}/.env`, import.meta.url));
  if (!existsSync(path)) return;
  for (const [name, value] of Object.entries(parseEnv(readFileSync(path, "utf8")))) {
    process.env[name] ??= value;
  }
}

/** The domain named by DOMAIN (default "shop"), with its own .env loaded first. */
export async function loadDomain(id = config.domain()): Promise<Domain> {
  const load = domains[id];
  if (!load) throw new Error(`Unknown DOMAIN "${id}". Known: ${domainIds.join(", ")}`);
  loadDomainEnv(id);
  return (await load()).default;
}
