import { z } from "zod";
import { defineTool, type Tool, type ToolContext } from "./tool.js";

// Handing over to a person. When someone asks for a human, is unhappy, or needs
// something the assistant can't do, the model prepares a handover: a summary
// for the team, so the person doesn't have to explain again. It's an action
// that needs approval (see actions.ts), so nothing is sent until the person
// clicks Approve. Then the domain's send() passes it to the support system: a
// ticket, a live-chat queue or an email.

export const HANDOVER_TOOL = "hand_over_to_person";

export interface Handover {
  reason: "asked_for_a_person" | "complaint" | "cant_help" | "sensitive";
  /** What's happened so far, written for the team. */
  summary: string;
  /** What the person wants from the team. */
  wants: string;
  urgency: "Normal" | "Urgent";
}

export interface HandoverConfig {
  /** Who it goes to, e.g. "our customer support team". */
  team: string;
  /** When to offer it, besides the person asking, e.g. "a faulty item, a refund the policy doesn't cover". */
  when?: string;
  /** When the team replies, for the card, e.g. "within 1 working day". */
  replyTime?: string;
  /**
   * Passes the handover to the support system. Runs only once the person approves.
   * Use context.actionId as an idempotency key.
   */
  send: (handover: Handover, context: ToolContext) => Promise<{ reference: string }>;
}

const REASONS = {
  asked_for_a_person: "Asked for a person",
  complaint: "Complaint",
  cant_help: "The assistant can't help",
  sensitive: "Needs a person's judgement",
} as const;

/** The handover tool a domain gets when it has a `handover` setup. */
export function createHandoverTool(cfg: HandoverConfig): Tool {
  return defineTool({
    name: HANDOVER_TOOL,
    label: "Preparing a handover",
    description:
      `Prepares a handover to ${cfg.team}, with a summary so the person doesn't have to explain again. ` +
      "Nothing is sent until they approve it on a card. Use it when they ask for a person, complain, or need " +
      `something you can't do${cfg.when ? `, such as ${cfg.when}` : ""}.`,
    schema: z.object({
      reason: z.enum(Object.keys(REASONS) as [keyof typeof REASONS, ...(keyof typeof REASONS)[]]),
      summary: z.string().min(10).max(1000).describe("What's happened so far, for the team, with any details given"),
      wants: z.string().min(3).max(300).describe("What the person wants the team to do"),
      urgency: z.enum(["Normal", "Urgent"]).default("Normal"),
    }),
    approval: {
      title: () => `Pass this conversation to ${cfg.team}`,
      details: (h) => ({
        Reason: REASONS[h.reason],
        "What you want": h.wants,
        "Summary for the team": h.summary,
        ...(h.urgency === "Urgent" && { Urgency: "Urgent" }),
      }),
    },
    run: async (h, context) => {
      const { reference } = await cfg.send(h, context ?? {});
      return {
        reference,
        message: `Passed to ${cfg.team}, reference ${reference}.${cfg.replyTime ? ` They'll reply ${cfg.replyTime}.` : ""}`,
      };
    },
  }) as unknown as Tool;
}

/** Rules the core adds to the prompt of a domain with a handover. */
export const handoverPromptRules = (cfg: HandoverConfig) => `
Handing over to a person:
- If the person asks for a human, complains, or needs something you can't do${cfg.when ? ` (such as ${cfg.when})` : ""},
  offer to pass the conversation to ${cfg.team} with ${HANDOVER_TOOL}. Write the summary so the team doesn't need to
  ask again. Don't argue them out of it, and don't promise what the team will decide.`;
