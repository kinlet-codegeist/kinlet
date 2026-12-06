import { UserFacingError } from "../domain/workspace-errors";
import { route } from "@forge/api";
import {
  validNativeId,
  type Checkpoint,
  type SourceVersion,
  type TaskReviewContext,
} from "../domain/workspace";
import type { AdfNode } from "../platform/atlassian-text";
import { operationId } from "./workspace-follow-up";
import {
  command,
  createWorkspaceBranch,
  observation,
  recordId,
  saveCapturedCheckpoint,
  type Actor,
} from "./workspace-resolver";
import { openRun } from "./workspace-runs";
import {
  captureSource,
  fitsWorkspace,
  jiraSourceVersion,
  resolveIssue,
} from "./workspace-sources";

const pageLimit = 5;

function linkId(value: unknown, origin: string) {
  if (typeof value !== "string" || !origin) return;
  try {
    const url = new URL(value);
    if (url.origin !== origin || url.protocol !== "https:") return;
    const id =
      url.pathname.match(
        /^\/wiki\/(?:spaces\/[^/]+\/)?pages\/(\d+)(?:\/|$)/,
      )?.[1] ??
      (url.pathname === "/wiki/pages/viewpage.action"
        ? url.searchParams.get("pageId")
        : undefined);
    return validNativeId(id) ? id : undefined;
  } catch {
    return undefined;
  }
}

function descriptionLinks(node: AdfNode | null): string[] {
  if (!node) return [];
  const urls: string[] = [];
  const nodes = [node];
  while (nodes.length) {
    const current = nodes.pop()!;
    if (typeof current.attrs?.url === "string") urls.push(current.attrs.url);
    for (const mark of current.marks ?? [])
      if (mark.type === "link" && typeof mark.attrs?.href === "string")
        urls.push(mark.attrs.href);
    nodes.push(...(current.content ?? []));
  }
  return urls;
}

async function readTask(actor: Actor, issueId: string) {
  const issue = await resolveIssue(actor.client, actor.project, issueId, true);
  const task = jiraSourceVersion(issue);
  if (!fitsWorkspace(task))
    throw new UserFacingError("This Jira task is too large to save for review.");
  let origin = "";
  try {
    origin = new URL(issue.self ?? "").origin;
  } catch {}
  const links = descriptionLinks(task.body);
  let incomplete = false;
  if (origin) {
    try {
      const response = await actor.client.requestJira(
        route`/rest/api/3/issue/${issueId}/remotelink`,
      );
      if (!response.ok) throw new Error();
      const remote = await response.json();
      if (Array.isArray(remote))
        for (const link of remote)
          if (typeof link?.object?.url === "string")
            links.push(link.object.url);
    } catch {
      incomplete = true;
    }
  }
  const candidates = [
    ...new Set(links.flatMap((url) => linkId(url, origin) ?? [])),
  ];
  return { task, candidates, incomplete };
}

command(
  "workspace.taskReviewContext",
  async (actor, payload): Promise<TaskReviewContext> => {
    if (!validNativeId(payload.issueId))
      throw new UserFacingError("Open a Jira task to prepare a review.");
    const { task, candidates, incomplete } = await readTask(
      actor,
      payload.issueId,
    );
    const results = await Promise.all(
      candidates.slice(0, pageLimit).map(async (id) => {
        try {
          const page = await captureSource(actor.client, actor.project, {
            kind: "confluence",
            id,
          });
          if (fitsWorkspace(page))
            return { id, title: page.title, version: page.version };
        } catch {}
        return undefined;
      }),
    );
    return {
      task: { key: task.key, title: task.title, version: task.version },
      pages: results.flatMap((page) => page ?? []),
      suggestionsIncomplete:
        incomplete ||
        candidates.length > pageLimit ||
        results.some((page) => !page),
    };
  },
);

command("workspace.prepareTaskReview", async (actor, payload) => {
  const { issueId, objective, version } = payload;
  const requestId = recordId(payload.requestId);
  if (
    !validNativeId(issueId) ||
    typeof objective !== "string" ||
    !objective.trim() ||
    objective.trim().length > 1000 ||
    typeof version !== "string"
  )
    throw new UserFacingError("Choose a Jira task and enter an objective.");
  const pages = payload.pages as
    Array<{ id: string; version: string }> | undefined;
  if (
    !Array.isArray(pages) ||
    pages.length > pageLimit ||
    pages.some(
      (page) =>
        !page ||
        !validNativeId(page.id) ||
        typeof page.version !== "string" ||
        !/^\d+$/.test(page.version),
    ) ||
    new Set(pages.map(({ id }) => id)).size !== pages.length
  )
    throw new UserFacingError("Choose the linked requirements to include.");
  const selected = pages
    .map(({ id, version }) => ({ id, version }))
    .sort((a, b) => a.id.localeCompare(b.id));
  const branchId = operationId(actor, requestId, "task-review", [
    issueId,
    version,
    selected,
    objective.trim(),
  ]);
  const runId = operationId(actor, requestId, "task-review-run", branchId);
  const old = (await actor.store.get<Checkpoint>("checkpoint", branchId))?.data;
  let key: string;
  if (old?.finishedAt) {
    const versions = await Promise.all(
      old.sources.map((ref) => observation(actor, old, ref)),
    );
    const first = versions[0];
    if (
      old.author !== actor.id ||
      first?.status !== "captured" ||
      versions.some((item) => item.status !== "captured")
    )
      throw new UserFacingError(
        "A saved source is no longer available. Review the task again.",
      );
    key = first.version.key;
  } else {
    const { task, candidates } = await readTask(actor, issueId);
    if (
      task.version !== version ||
      selected.some(({ id }) => !candidates.slice(0, pageLimit).includes(id))
    )
      throw new UserFacingError(
        "The task or its links changed. Reload the context before preparing the review.",
      );
    const linked = await Promise.all(
      selected.map(async ({ id, version }): Promise<SourceVersion> => {
        const page = await captureSource(actor.client, actor.project, {
          kind: "confluence",
          id,
        });
        if (!fitsWorkspace(page) || page.version !== version)
          throw new UserFacingError(
            "A selected requirement changed. Reload the context before preparing the review.",
          );
        return page;
      }),
    );
    key = task.key;
    await saveCapturedCheckpoint(actor, branchId, "Agent review for " + key, [
      task,
      ...linked,
    ]);
  }
  await createWorkspaceBranch(actor, {
    requestId: branchId,
    checkpointId: branchId,
    name: "Agent review for " + key,
  });
  return openRun(actor, {
    requestId: runId,
    branchId,
    expectedRevision: 0,
    objective: objective.trim(),
  });
});
