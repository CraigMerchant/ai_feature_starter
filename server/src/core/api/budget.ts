import { config } from "../config.js";

/**
 * Daily spending and question limits for the API, counted per UTC day in this
 * process. They reset at midnight UTC and when the server restarts, and each
 * instance counts on its own. The OpenRouter key's credit limit stays the hard
 * backstop; this stops one busy day from using all of it.
 */
export class DailyBudget {
  private day = "";
  private spentUsd = 0;
  private questions = 0;

  private roll() {
    const today = new Date().toISOString().slice(0, 10);
    if (today !== this.day) {
      this.day = today;
      this.spentUsd = 0;
      this.questions = 0;
    }
  }

  /** Why the API should refuse new questions today, or null if it shouldn't. */
  exhausted(): string | null {
    this.roll();
    const budget = config.dailyBudgetUsd();
    const limit = config.dailyQuestionLimit();
    if (budget != null && this.spentUsd >= budget) return "budget";
    if (limit != null && this.questions >= limit) return "questions";
    return null;
  }

  /** Counts a finished question and what it cost (null when the provider doesn't report cost). */
  record(costUsd: number | null) {
    this.roll();
    const before = this.exhausted();
    this.questions++;
    if (costUsd != null) this.spentUsd += costUsd;
    if (!before && this.exhausted()) {
      console.warn(
        `[budget] daily limit reached: $${this.spentUsd.toFixed(4)} over ${this.questions} questions. ` +
          "New questions are refused until midnight UTC.",
      );
    }
  }
}
