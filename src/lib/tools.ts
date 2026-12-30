// The tools whose usage is stored, one line each. Everything that differs between them on the server and on screen is asked here, so a new
// tool is its reader in plugin/scripts (see ctt_reader.py), one entry in TOOLS and its models' prices in pricing.ts. Safe for the browser.
import type { Plan } from "./account-plan";

export type Tool = {
  /** The reader's id; it also starts every message_id of the tool ("codex:..."). */
  id: string;
  name: string;
  /** Who answers in a chat, and whose name the account group carries. */
  short: string;
  /** Stable across agent selection, dates and the order accounts were discovered. */
  color: string;
  /** Starts the tool's account ids: 16 hex digits, never changed once used. Claude Code has none, its ids are plain hashes. */
  prefix: string | null;
  /** Who makes the models, and what the person pays them for: "ChatGPT" in "ChatGPT Plus". */
  maker: string; plan: string;
  /** Its own app shows how much of a limit is left, not how much is used. */
  countsDown: boolean;
  plans: readonly Plan[];
  /** The plan behind the plan word the tool records. */
  planOf: (word: string) => Plan;
};

export const CLAUDE: Tool = {
  id: "claude", name: "Claude Code", short: "Claude", color: "var(--tier-opus)", prefix: null, maker: "Anthropic", plan: "Claude", countsDown: false,
  plans: ["pro", "max5", "max20", "api", "other"], planOf: () => "other",
};
export const CODEX: Tool = {
  id: "codex", name: "Codex", short: "Codex", color: "#4161f7", prefix: "c0dec0dec0dec0de", maker: "OpenAI", plan: "ChatGPT", countsDown: true,
  plans: ["plus", "gptpro", "api", "other"], planOf: (w) => (/^pro/i.test(w) ? "gptpro" : /^plus$/i.test(w) ? "plus" : "other"),
};
export const TOOLS: Tool[] = [CLAUDE, CODEX];

const HEX = /^[0-9a-f]{64}$/;
/** The tool an account id belongs to; anything without another tool's prefix is Claude Code's. */
export const toolOf = (account: string | null | undefined): Tool =>
  (account && HEX.test(account) && TOOLS.find((t) => t.prefix && account.startsWith(t.prefix))) || CLAUDE;
export const isClaudeAccount = (account: string | null | undefined) => toolOf(account) === CLAUDE;
export const toolById = (id: unknown): Tool | undefined => TOOLS.find((t) => t.id === id);
/** The stored id of a tool's account, from the hash its reader sends. */
export const accountOf = (tool: Tool, hash: string) => (tool.prefix ? tool.prefix + hash.slice(0, 64 - tool.prefix.length) : hash);
const like = (op: string, join: string) => (col: string) => TOOLS.flatMap((t) => (t.prefix ? [`${col} ${op} '${t.prefix}%'`] : [])).join(` ${join} `);
/** SQL: the column holds a Claude Code account, or is null. */
export const claudeSql = (col: string) => `(${col} is null or ${like("not like", "and")(col)})`;
/** SQL: the column holds an account of a tool other than Claude Code. Null when the column is. */
export const otherToolSql = (col: string) => `(${like("like", "or")(col)})`;
