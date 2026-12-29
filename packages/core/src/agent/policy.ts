import type { Settings } from "../types";

/** Names calls get when the agent didn't give one. Exempting them would exempt every unnamed agent, so they never count. */
const UNNAMED_AGENTS: readonly string[] = ["agent", "cli"];

export const canExempt = (agent: string): boolean => !UNNAMED_AGENTS.includes(agent);

/** What `settings.agents.send` means for one agent: 'ask' becomes 'allow' for agents the user exempted. */
export function sendRule(agents: Settings["agents"], agent: string): Settings["agents"]["send"] {
  if (agents.send === "ask" && canExempt(agent) && agents.sendWithoutAsking.includes(agent)) return "allow";
  return agents.send;
}
