import { unwrapWorkspaceResult, type WorkspaceFailure } from "../domain/workspace-errors";

export async function workspaceRequest<T>(
  action: string,
  payload: Record<string, unknown> = {},
): Promise<T> {
  const { invoke } = await import("@forge/bridge");
  const result = await invoke<T | WorkspaceFailure>("workspace." + action, payload);
  return unwrapWorkspaceResult(result as T | WorkspaceFailure);
}
