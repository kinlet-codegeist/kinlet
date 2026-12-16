import type { WorkspaceRun } from "../domain/workspace";
import { reportFailure } from "./workspace-errors";
import type { WorkspaceStore } from "./workspace-store";

export type AgentActivity = { name?: string; lastUsedAt: string };

const kind = "agent";
const maxAgents = 20;
const writeIntervalMs = 5 * 60 * 1000;

/** Agents report their own name, so keep it short and free of markup. */
export function agentName(value: unknown) {
  if (typeof value !== "string") return undefined;
  const name = value
    .replace(/[^\p{L}\p{N} ._()-]/gu, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 40)
    .trim();
  return name || undefined;
}

/**
 * Remember that an agent used Kinlet in this project. Atlassian doesn't tell
 * the app which MCP clients are connected. Only the name and time are saved,
 * and a failure never blocks the agent's own request.
 */
export async function recordAgentActivity(
  store: WorkspaceStore,
  runId: string,
  value: unknown,
) {
  try {
    const name = agentName(value);
    const run = name && (await store.get<WorkspaceRun>("run", runId));
    if (run && run.data.agentName !== name)
      await store.replace("run", runId, run.seq, { ...run.data, agentName: name });
    const id = name?.toLowerCase() ?? "unnamed";
    const data: AgentActivity = {
      ...(name && { name }),
      lastUsedAt: new Date().toISOString(),
    };
    const current = await store.get<AgentActivity>(kind, id);
    if (current) {
      if (Date.now() - Date.parse(current.data.lastUsedAt) >= writeIntervalMs)
        await store.replace(kind, id, current.seq, data);
      return;
    }
    if ((await store.recent(kind, undefined, maxAgents)).length < maxAgents)
      await store.insert(kind, id, data);
  } catch (error) {
    reportFailure("record agent activity", error);
  }
}

export async function listAgentActivity(store: WorkspaceStore) {
  return (await store.recent<AgentActivity>(kind, undefined, maxAgents))
    .map(({ data }) => data)
    .sort((a, b) => b.lastUsedAt.localeCompare(a.lastUsedAt));
}
