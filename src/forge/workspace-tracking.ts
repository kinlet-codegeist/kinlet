import { UserFacingError, type Failure } from "../domain/workspace-errors";
import { reportFailure } from "./workspace-errors";
import api, { getAppContext, route } from "@forge/api";
import { type Scope, type SourceRef, validNativeId } from "../domain/workspace";
import { command, forEachBatch, type Actor } from "./workspace-resolver";
import {
  dueTrackingProjects,
  projectStore,
  trackingProjects,
} from "./workspace-store";
import { isAccessUnavailable, workspacePermissions } from "./workspace-sources";
import {
  captureAutomaticSource,
  type StorageUsage,
} from "./workspace-tracking-capture";

type SyncCounts = { issues: number; pages: number; additional: number };

type Tracking = {
  enabled: boolean;
  owner: string;
  phase: "issues" | "pages" | "linked";
  cursor?: string;
  spaceId?: string;
  linkedIndex?: number;
  counts?: SyncCounts;
  lastSyncCounts?: SyncCounts;
  lastSuccessfulSync?: string;
  lastReconciledAt?: string;
  lastReconcileFailureAt?: string;
  lastError?: string; // Legacy records may contain raw error text.
  syncFailure?: Failure;
  /** "changes" scans read only Jira tasks updated since the previous scan. */
  mode?: "full" | "changes";
  scanStartedAt?: string;
  lastScanStartedAt?: string;
  lastFullSync?: string;
};

// Forge SQL requests are metered. Idle projects should cost a few requests per
// hour: a full scan of every source runs at most daily, and the hourly scan
// reads only Jira tasks updated since the previous scan. Product events still
// capture individual Jira and Confluence changes as they happen.
const fullSyncIntervalMs = 24 * 60 * 60 * 1000;
const changeOverlapMinutes = 15;
const changePageSize = 50;

function requireManager(actor: Actor) {
  if (!actor.canManage)
    throw new UserFacingError("A project or Jira administrator must manage tracking.");
}

async function backgroundActor(project: string, owner: string): Promise<Actor> {
  const client = api.asUser(owner);
  if (!(await workspacePermissions(client, project)))
    throw new UserFacingError(
      "The tracking account no longer administers this project. An administrator must restart tracking.",
    );
  return {
    id: owner,
    project,
    canManage: true,
    client,
    store: projectStore(project),
  };
}

function nextCursor(next: unknown) {
  if (typeof next !== "string" || !next) return undefined;
  try {
    const cursor = new URL(next, "https://example.invalid").searchParams.get(
      "cursor",
    );
    if (!cursor)
      throw new Error("Confluence returned an invalid continuation cursor.");
    return cursor;
  } catch {
    throw new Error("Confluence returned an invalid continuation cursor.");
  }
}

// Advance one bounded page. Cursor changes use compare-and-swap: duplicate or
// concurrent invocations can repeat a page but cannot move the cursor backward.
export async function reconcileTracking(
  project: string,
  dueBefore?: string,
  { full = false }: { full?: boolean } = {},
) {
  const store = projectStore(project);
  const row = await store.get<Tracking>("tracking", "current");
  if (!row?.data.enabled) return;
  const previous = row.data;
  // Another invocation or a manual check can finish after batch selection.
  if (
    dueBefore &&
    ((previous.lastReconcileFailureAt ?? "") > dueBefore ||
      (!previous.counts && (previous.lastSuccessfulSync ?? "") > dueBefore))
  )
    return;
  const checkedAt = new Date().toISOString();
  const counts = {
    ...(previous.counts ?? { issues: 0, pages: 0, additional: 0 }),
  };
  // A scan starts when none is in progress. Choose its mode once; unfinished
  // scans keep their mode across invocations and failures.
  const starting = !previous.counts;
  const lastFull = Date.parse(previous.lastFullSync ?? "");
  const lastStart = Date.parse(previous.lastScanStartedAt ?? "");
  const mode = !starting
    ? (previous.mode ?? "full")
    : !full &&
        previous.phase === "issues" &&
        Date.parse(checkedAt) - lastFull < fullSyncIntervalMs &&
        Date.parse(checkedAt) - lastStart < fullSyncIntervalMs
      ? "changes"
      : "full";
  let next: Tracking = {
    ...previous,
    counts,
    mode,
    scanStartedAt: starting ? checkedAt : previous.scanStartedAt,
    lastReconciledAt: checkedAt,
    lastReconcileFailureAt: undefined,
    lastError: undefined,
    syncFailure: undefined,
  };
  const usage: StorageUsage = { added: 0 };
  try {
    const actor = await backgroundActor(project, previous.owner);
    const contexts = getAppContext().installation?.contexts.map(String) ?? [];
    // Treat an absent optional product differently from a failed request to
    // a connected product. An unknown installation still attempts discovery.
    const jiraOnly =
      contexts.some((context) => context.startsWith("ari:cloud:jira:")) &&
      !contexts.some((context) => context.startsWith("ari:cloud:confluence:"));
    function finishSync(): Tracking {
      return {
        ...next,
        phase: "issues",
        cursor: undefined,
        linkedIndex: undefined,
        counts: undefined,
        mode: undefined,
        scanStartedAt: undefined,
        lastScanStartedAt: next.scanStartedAt ?? checkedAt,
        lastFullSync:
          mode === "full"
            ? (next.scanStartedAt ?? checkedAt)
            : previous.lastFullSync,
        lastSyncCounts: mode === "full" ? counts : previous.lastSyncCounts ?? counts,
        lastSuccessfulSync: new Date().toISOString(),
      };
    }
    if (mode === "changes" && previous.phase === "issues") {
      // Relative JQL avoids time-zone conversion of the tracking account.
      const minutes =
        Math.ceil((Date.parse(checkedAt) - lastStart) / 60_000) +
        changeOverlapMinutes;
      const jql = `project = ${project} AND updated >= -${minutes}m ORDER BY key ASC`;
      const response = await actor.client.requestJira(
        route`/rest/api/3/search/jql?jql=${jql}&fields=id&maxResults=${String(changePageSize)}`,
      );
      if (!response.ok)
        throw new Error("Jira search is unavailable. Retry synchronization.");
      const result = await response.json();
      if (!Array.isArray(result.issues))
        throw new Error("Jira returned an incomplete task list.");
      if (result.isLast === false || result.nextPageToken) {
        // Too many changes for one step: fall back to a complete scan.
        next = { ...next, mode: "full", cursor: undefined };
      } else {
        await forEachBatch(result.issues, async (issue: { id?: unknown }) => {
          if (!validNativeId(String(issue.id)))
            throw new Error("Jira returned an invalid task ID.");
          await captureAutomaticSource(
            actor,
            { kind: "jira", id: String(issue.id) },
            usage,
          );
        });
        counts.issues += result.issues.length;
        next = finishSync();
      }
    } else if (previous.phase === "issues") {
      const jql = `project = ${project} ORDER BY key ASC`;
      const response = previous.cursor
        ? await actor.client.requestJira(
            route`/rest/api/3/search/jql?jql=${jql}&fields=id&maxResults=10&nextPageToken=${previous.cursor}`,
          )
        : await actor.client.requestJira(
            route`/rest/api/3/search/jql?jql=${jql}&fields=id&maxResults=10`,
          );
      if (!response.ok)
        throw new Error("Jira search is unavailable. Retry synchronization.");
      const result = await response.json();
      if (!Array.isArray(result.issues))
        throw new Error("Jira returned an incomplete task list.");
      await forEachBatch(result.issues, async (issue: { id?: unknown }) => {
        if (!validNativeId(String(issue.id)))
          throw new Error("Jira returned an invalid task ID.");
        await captureAutomaticSource(
          actor,
          { kind: "jira", id: String(issue.id) },
          usage,
        );
      });
      counts.issues += result.issues.length;
      const token = result.nextPageToken;
      if (token !== undefined && typeof token !== "string")
        throw new Error("Jira returned an invalid continuation cursor.");
      if (result.isLast === false && !token)
        throw new Error(
          "Jira returned an incomplete task list. Retry synchronization.",
        );
      if (token && token === previous.cursor)
        throw new Error(
          "Jira returned a repeated continuation cursor. Retry synchronization.",
        );
      next = token
        ? { ...next, cursor: token }
        : jiraOnly
          ? finishSync()
          : { ...next, phase: "pages", cursor: undefined };
    } else if (jiraOnly) {
      next = finishSync();
    } else if (previous.phase === "pages") {
      let spaceId = previous.spaceId;
      if (!spaceId) {
        const response = await actor.client.requestJira(
          route`/rest/api/3/project/${project}`,
        );
        if (!response.ok) throw new Error("Could not read the Jira project.");
        const projectInfo = await response.json();
        if (
          typeof projectInfo.key !== "string" ||
          !/^[A-Z][A-Z0-9_]*$/.test(projectInfo.key)
        )
          throw new Error("The Jira project key is unavailable.");
        const spaces = await actor.client.requestConfluence(
          route`/wiki/api/v2/spaces?keys=${projectInfo.key}&status=current&limit=1`,
        );
        if (isAccessUnavailable(spaces.status))
          throw new UserFacingError(
            "The tracking account can't open Confluence. Restore its access, then select Check for changes.",
          );
        if (!spaces.ok)
          throw new Error(
            "Confluence space discovery is unavailable. Check access and retry.",
          );
        const result = await spaces.json();
        if (!Array.isArray(result.results))
          throw new Error("Confluence returned an incomplete space list.");
        if (!result.results.length) {
          next = {
            ...next,
            phase: "linked",
            cursor: undefined,
            linkedIndex: 0,
          };
        } else {
          spaceId = String(result.results[0].id);
          if (!validNativeId(spaceId))
            throw new Error("Confluence returned an invalid space ID.");
          next = { ...next, spaceId };
        }
      }
      if (spaceId) {
        const response = previous.cursor
          ? await actor.client.requestConfluence(
              route`/wiki/api/v2/spaces/${spaceId}/pages?status=current&limit=10&cursor=${previous.cursor}`,
            )
          : await actor.client.requestConfluence(
              route`/wiki/api/v2/spaces/${spaceId}/pages?status=current&limit=10`,
            );
        if (isAccessUnavailable(response.status))
          throw new UserFacingError(
            "The tracking account can't open pages in this Confluence space. Ask a space administrator for access, then select Check for changes.",
          );
        if (!response.ok)
          throw new Error(
            "Confluence page discovery is unavailable. Check access and retry.",
          );
        const result = await response.json();
        if (!Array.isArray(result.results))
          throw new Error("Confluence returned an incomplete page list.");
        await forEachBatch(result.results, async (page: { id?: unknown }) => {
          if (!validNativeId(String(page.id)))
            throw new Error("Confluence returned an invalid page ID.");
          await captureAutomaticSource(
            actor,
            { kind: "confluence", id: String(page.id) },
            usage,
          );
        });
        counts.pages += result.results.length;
        const cursor = nextCursor(result._links?.next);
        if (cursor && cursor === previous.cursor)
          throw new Error(
            "Confluence returned a repeated continuation cursor. Retry synchronization.",
          );
        next = cursor
          ? { ...next, cursor }
          : { ...next, phase: "linked", cursor: undefined, linkedIndex: 0 };
      }
    } else {
      const scope = await store.get<Scope>("scope", "current");
      const pages = (scope?.data.sources ?? []).filter(
        (source) => source.kind === "confluence",
      );
      const offset = previous.linkedIndex ?? 0;
      const batch = pages.slice(offset, offset + 10);
      await forEachBatch(batch, (source) =>
        captureAutomaticSource(actor, source, usage),
      );
      counts.additional += batch.length;
      next =
        offset + 10 < pages.length
          ? { ...next, linkedIndex: offset + 10 }
          : finishSync();
    }
  } catch (error) {
    next = {
      ...previous,
      lastReconciledAt: checkedAt,
      lastReconcileFailureAt: checkedAt,
      lastError: undefined,
      syncFailure: reportFailure("reconcile tracking", error),
    };
  }
  const saved = await store.replace("tracking", "current", row.seq, next);
  return saved ? next : undefined;
}

command("workspace.trackingStatus", async (actor) => {
  const row = await actor.store.get<Tracking>("tracking", "current");
  if (!row) return { enabled: false };
  const {
    owner: _owner,
    lastReconciledAt: _lastReconciledAt,
    lastReconcileFailureAt: _lastReconcileFailureAt,
    lastError: legacyFailure,
    ...status
  } = row.data;
  return {
    ...status,
    syncFailure: status.syncFailure ?? (legacyFailure
      ? { message: "Kinlet couldn't sync this project. Try again." }
      : undefined),
  };
});

command("workspace.enableTracking", async (actor) => {
  requireManager(actor);
  const current = await actor.store.get<Tracking>("tracking", "current");
  const tracking: Tracking = {
    enabled: true,
    owner: actor.id,
    phase: "issues",
  };
  const saved = current
    ? await actor.store.replace("tracking", "current", current.seq, tracking)
    : await actor.store.insert("tracking", "current", tracking);
  if (!saved)
    throw new UserFacingError("Tracking settings changed. Reload and try again.");
  // Finish small projects now so the first history doesn't wait for the
  // hourly check, and the page doesn't need to poll.
  await advanceTracking(actor.project, Date.now() + firstScanBudgetMs);
  return { enabled: true };
});

command("workspace.retryTracking", async (actor) => {
  requireManager(actor);
  // A manual check reads every source, including Confluence pages.
  await reconcileTracking(actor.project, undefined, { full: true });
  return { attempted: true };
});

command("workspace.disableTracking", async (actor) => {
  requireManager(actor);
  const current = await actor.store.get<Tracking>("tracking", "current");
  if (
    current &&
    !(await actor.store.replace("tracking", "current", current.seq, {
      ...current.data,
      enabled: false,
    }))
  )
    throw new UserFacingError("Tracking settings changed. Reload and try again.");
  return { enabled: false };
});

// The scheduled trigger runs hourly. Allow for invocation jitter so a project
// checked at 12:00:30 is still due at 13:00:10.
const reconciliationIntervalMs = 55 * 60 * 1000;
const firstScanBudgetMs = 15_000;
const scheduledBudgetMs = 180_000;

/** Run bounded steps for one project until it finishes, fails or runs out of time. */
async function advanceTracking(project: string, deadline: number, dueBefore?: string) {
  for (let i = 0; i < 10; i++) {
    if (Date.now() >= deadline) return false;
    const current = await reconcileTracking(project, dueBefore);
    if (current?.syncFailure || !current?.counts) return true;
  }
  return true;
}

export async function reconcileAllTracking() {
  const started = Date.now();
  const dueBefore = new Date(started - reconciliationIntervalMs).toISOString();
  // This hourly trigger also resumes unfinished scans. Repeated errors wait an
  // hour. Product events still capture individual changes immediately.
  const projects = await dueTrackingProjects(dueBefore);
  for (const project of projects) {
    if (!(await advanceTracking(project, started + scheduledBudgetMs, dueBefore)))
      return;
  }
}

async function captureEvent(project: string, source: SourceRef) {
  const store = projectStore(project);
  const row = await store.get<Tracking>("tracking", "current");
  if (!row?.data.enabled) return;
  try {
    const actor = await backgroundActor(project, row.data.owner);
    await captureAutomaticSource(actor, source);
  } catch (error) {
    await store.replace("tracking", "current", row.seq, {
      ...row.data,
      lastError: undefined,
      syncFailure: reportFailure("track a source change", error),
    });
  }
}

export async function jiraTrackingEvent(event: {
  issue?: { id?: unknown; fields?: { project?: { id?: unknown } } };
}) {
  const id = String(event.issue?.id ?? "");
  const project = String(event.issue?.fields?.project?.id ?? "");
  if (validNativeId(id) && validNativeId(project))
    await captureEvent(project, { kind: "jira", id });
}

export async function confluenceTrackingEvent(event: {
  content?: { id?: unknown; space?: { id?: unknown } };
}) {
  const id = String(event.content?.id ?? "");
  const space = String(event.content?.space?.id ?? "");
  if (!validNativeId(id)) return;
  let after = "";
  do {
    const projects = await trackingProjects(after);
    for (const project of projects) {
      const store = projectStore(project);
      const tracking = await store.get<Tracking>("tracking", "current");
      if (!tracking?.data.enabled) continue;
      const scope = await store.get<Scope>("scope", "current");
      if (
        (validNativeId(space) && tracking.data.spaceId === space) ||
        scope?.data.sources.some(
          (source) => source.kind === "confluence" && source.id === id,
        )
      )
        await captureEvent(project, { kind: "confluence", id });
    }
    if (projects.length < 25) return;
    after = projects[projects.length - 1];
  } while (true);
}
