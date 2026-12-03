import { z } from "zod";
import type OpenAI from "openai";
import type { User } from "./auth.js";

/**
 * A tool the model can call: a name, a description the model reads, a Zod
 * schema that checks its arguments, and the code that runs it. Whatever run()
 * returns is sent back to the model as JSON.
 */
export interface Tool<S extends z.ZodObject = z.ZodObject> {
  name: string;
  /** What the web app shows while it runs, e.g. "Checking queue times". */
  label?: string;
  description: string;
  schema: S;
  run: (input: z.infer<S>, context?: ToolContext) => Promise<unknown>;
  /**
   * Roles allowed to use the tool, any one of them (from the user's token, or a
   * demo user's roles). Users without one never see it, and can't call it.
   * Leave out for everyone.
   */
  roles?: string[];
  /**
   * For a tool that changes something (submits, sends, books, pays): the model
   * can only propose it. The web app shows the proposal as a card with these
   * words and Approve and Cancel buttons, and run() runs only once the person
   * approves. Return { message } from run() to tell them what happened.
   * See README: "Actions that need approval".
   */
  approval?: {
    /** One line for the card, e.g. "Submit IT ticket: Laptop won't charge". */
    title: (input: z.infer<S>) => string;
    /** Labelled values the person should check before approving. */
    details?: (input: z.infer<S>) => Record<string, string>;
    /**
     * Checks the action can go ahead before it's shown, e.g. that a class has a
     * space. Return why not, and the model gets that instead of a card. run()
     * should check again, because things can change before the person approves.
     */
    check?: (input: z.infer<S>) => string | null | Promise<string | null>;
  };
}

export interface ToolContext {
  /** Who the tool runs for. The same as currentUser() from core/auth.ts. */
  user?: User;
  /**
   * For an approved action, its id. Pass it to the system that does the work as
   * an idempotency key, so the action can't happen twice.
   */
  actionId?: string;
}

export function defineTool<S extends z.ZodObject>(tool: Tool<S>): Tool<S> {
  return tool;
}

/** The OpenAI-style function definition for a tool. */
export function toFunctionTool(tool: Tool): OpenAI.Chat.Completions.ChatCompletionTool {
  const { $schema: _ignored, ...parameters } = z.toJSONSchema(tool.schema, { io: "input" }) as Record<string, unknown>;
  return {
    type: "function",
    function: { name: tool.name, description: tool.description, parameters },
  };
}
