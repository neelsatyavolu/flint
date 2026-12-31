import { existsSync, lstatSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { FlintApi } from "../api";
import { COMMAND_NAME, commandDirs, OLD_COMMAND_NAME, wrapperScript } from "../agent/command";
import { agentPaths } from "../agent/paths";
import { canExempt } from "../agent/policy";
import { installSkill, removeSkill, skillStatus } from "../agent/skill";
import { writeFileAtomic } from "../codes/helper/files";
import { logger } from "../log";
import { FlintError, type AgentActivity } from "../types";
import type { ServiceContext } from "./context";

const log = logger("service.agents");

export type AgentsApi = Pick<FlintApi, "listAgentActivity" | "agentInfo" | "installCli" | "agentSkillStatus" | "installAgentSkill" | "removeAgentSkill">;

const MAX_SCAN = 500;

function installDirs(ctx: ServiceContext): string[] {
  return ctx.options.cliInstallDirs ?? commandDirs();
}

function installedAt(ctx: ServiceContext): string | null {
  for (const name of [COMMAND_NAME, OLD_COMMAND_NAME]) {
    for (const dir of installDirs(ctx)) {
      const path = join(dir, name);
      try {
        lstatSync(path);
        return path;
      } catch { /* not there */ }
    }
  }
  return null;
}

/**
 * Called by approveSend (service/compose.ts) so the Agent Activity row follows the decision.
 * Finds the newest awaiting_approval row for this scheduled send and sets its status.
 */
export function markApproval(ctx: ServiceContext, scheduledId: number, status: "approved" | "denied"): AgentActivity | null {
  const row = ctx.store.listActivity({ limit: MAX_SCAN, status: "awaiting_approval" })
    .find((a) => a.detail.scheduledId === scheduledId);
  if (!row) return null;
  const updated = ctx.store.updateActivity(row.id, { status, detail: { decidedAt: ctx.now() } });
  ctx.emit({ type: "agent_activity", activity: updated });
  return updated;
}

export function agentsApi(ctx: ServiceContext): AgentsApi {
  const home = (): string => ctx.options.agentHome ?? homedir();
  const api: AgentsApi = {
    async listAgentActivity(opts) {
      return ctx.store.listActivity(opts ?? {});
    },

    async agentInfo() {
      const cliPath = installedAt(ctx);
      return { ...agentPaths(ctx.platform.dataDir), cliInstalled: cliPath !== null, cliPath, knownAgents: ctx.store.listAgentNames().filter(canExempt) };
    },

    async installCli() {
      const script = ctx.options.cliPath;
      if (!script || !existsSync(script)) {
        throw new FlintError("not_found", "This build of Penfold doesn't include the penfold command.");
      }
      const body = wrapperScript(process.execPath, script, Boolean(process.versions.electron));
      let lastError = "";
      for (const dir of installDirs(ctx)) {
        const path = join(dir, COMMAND_NAME);
        try {
          writeFileAtomic(path, body, 0o755);
          log.info("installed the penfold command", { path });
          return { path };
        } catch (error) {
          lastError = (error as Error).message;
          log.warn("could not install the penfold command here", { dir, reason: lastError });
        }
      }
      throw new FlintError("permission", "Penfold couldn't write the penfold command. Check that ~/.local/bin is writable.");
    },

    async agentSkillStatus() {
      return skillStatus(home());
    },

    async installAgentSkill() {
      // The skill tells agents to run `penfold`, so put the command on the PATH first.
      if (!installedAt(ctx)) {
        await api.installCli().catch((error: Error) => log.warn("installing the skill without the penfold command", { reason: error.message }));
      }
      const status = installSkill(home(), ctx.platform.appVersion);
      log.info("installed the penfold skill", { targets: status.targets.filter((t) => t.installed).map((t) => t.id) });
      return status;
    },

    async removeAgentSkill() {
      return removeSkill(home());
    },
  };
  return api;
}
