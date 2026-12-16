import { UserFacingError } from "../domain/workspace-errors";
import { reportFailure, requiresAtlassianConsent } from "./workspace-errors";
import { createHash } from "node:crypto";
import api, { getAppContext } from "@forge/api";
import Resolver, { type Request } from "@forge/resolver";
import {
  requireName,
  requireSource,
  reviewFields,
  sourceKey,
  validNativeId,
  validRecordId,
  workspaceLimits,
  type AgentTaskVersion,
  type Branch,
  type BranchRevision,
  type Checkpoint,
  type CheckpointSummary,
  type DraftChange,
  type WorkspaceProposal,
  type WorkspacePublication,
  type WorkspaceRun,
  type Coverage,
  type Observation,
  type MilestoneSource,
  type ProjectStateComparison,
  type Scope,
  type RepairEvidence,
  type RepairScope,
  type SourceRef,
  type SourceVersion,
} from "../domain/workspace";
import { listAgentActivity } from "./agent-activity";
import {
  migrateWorkspace,
  projectStore,
  projectStateSourceLimit,
  type WorkspaceStore,
} from "./workspace-store";
import {
  canReadSource,
  captureSource,
  fitsWorkspace,
  resolveIssue,
  resolvePage,
  workspacePermissions,
  type UserApi,
} from "./workspace-sources";
import {
  canSeeDraft,
  changedCitationExcerpts,
  checkCitations,
  sourceAccess,
  validateDraftEvidence,
} from "./workspace-evidence";

export const resolver = new Resolver();
export type Actor = {
  id: string;
  project: string;
  canManage: boolean;
  client: UserApi;
  store: WorkspaceStore;
};
type StoredRevision = BranchRevision & { requestId: string };
const scopeId = "current";

async function authorize({ context }: Request): Promise<Actor> {
  const project = String(context.extension?.project?.id ?? "");
  const id = context.accountId;
  if (!validNativeId(project) || typeof id !== "string" || !id)
    throw new UserFacingError("Open Kinlet from a Jira project.");
  return authorizeProject(project, id);
}

export async function authorizeProject(
  project: string,
  id: string,
): Promise<Actor> {
  if (!validNativeId(project) || typeof id !== "string" || !id)
    throw new UserFacingError("Open Kinlet from a Jira project.");
  const client = api.asUser();
  return {
    id,
    project,
    client,
    canManage: await workspacePermissions(client, project),
    store: projectStore(project),
  };
}

export function command<T>(
  name: string,
  callback: (actor: Actor, payload: Record<string, unknown>) => Promise<T>,
) {
  resolver.define(name, async (request) => {
    try {
      const actor = await authorize(request);
      return await callback(actor, request.payload ?? {});
    } catch (error) {
      // Forge needs its original authentication error to trigger user consent.
      if (requiresAtlassianConsent(error)) throw error;
      return { kinletFailure: reportFailure(name, error) };
    }
  });
}

export function recordId(value: unknown) {
  if (!validRecordId(value))
    throw new UserFacingError("Choose an available workspace record.");
  return value;
}

function requireAdmin(actor: Actor) {
  if (!actor.canManage)
    throw new UserFacingError("A Jira project administrator must set up this workspace.");
}

export async function required<T>(
  store: WorkspaceStore,
  kind: string,
  id: string,
) {
  const row = await store.get<T>(kind, id);
  if (!row) throw new UserFacingError("This workspace record is unavailable.");
  return row;
}

export function observationId(checkpoint: string, source: SourceRef) {
  return checkpoint + ":" + sourceKey(source);
}

async function observe(actor: Actor, source: SourceRef): Promise<Observation> {
  try {
    const version = await captureSource(actor.client, actor.project, source);
    if (!fitsWorkspace(version)) return { status: "too_large" };
    return { status: "captured", version };
  } catch {
    return { status: "unavailable" };
  }
}

export async function forEachBatch<T>(
  values: T[],
  callback: (value: T) => Promise<unknown>,
) {
  for (let i = 0; i < values.length; i += 4) {
    await Promise.all(values.slice(i, i + 4).map(callback));
  }
}

export function automaticCapture(checkpoint: Checkpoint) {
  return (
    checkpoint.sources.length === 1 &&
    /^Automatic (Jira|Confluence) capture$/.test(checkpoint.name)
  );
}

function checkpointSummary({
  sources,
  sourceCheckpoints: _references,
  ...checkpoint
}: Checkpoint): CheckpointSummary {
  return {
    ...checkpoint,
    sourceCount: sources.length,
    automatic: automaticCapture({ ...checkpoint, sources }),
  };
}

async function storedObservation(
  actor: Actor,
  checkpoint: Checkpoint,
  source: SourceRef,
) {
  const baseId =
    checkpoint.sourceCheckpoints?.[sourceKey(source)] ?? checkpoint.id;
  return (
    await actor.store.get<Observation>(
      "observation",
      observationId(baseId, source),
    )
  )?.data;
}

async function coverage(
  actor: Actor,
  checkpoint: Checkpoint,
): Promise<Coverage> {
  const visible: Coverage = { sources: [], unavailable: 0 };
  await forEachBatch(checkpoint.sources, async (source) => {
    if (!(await canReadSource(actor.client, actor.project, source))) {
      visible.unavailable++;
      return;
    }
    const captured = await storedObservation(actor, checkpoint, source);
    const label =
      captured?.status === "captured"
        ? captured.version.title + " (" + captured.version.key + ")"
        : (source.kind === "jira" ? "Jira ticket " : "Confluence page ") +
          source.id;
    visible.sources.push({
      source,
      label,
      status: captured?.status ?? "pending",
    });
  });
  visible.sources.sort((a, b) => a.label.localeCompare(b.label));
  return visible;
}

command("workspace.coverage", async (actor, payload) => {
  const checkpoint = (
    await required<Checkpoint>(
      actor.store,
      "checkpoint",
      recordId(payload.checkpointId),
    )
  ).data;
  return coverage(actor, checkpoint);
});

command("workspace.checkpointHistory", async (actor, payload) => {
  const cursor = payload.cursor;
  if (cursor !== undefined && cursor !== null) {
    if (typeof cursor !== "object") throw new Error("Invalid history cursor.");
    const candidate = cursor as { at?: unknown; id?: unknown };
    if (
      typeof candidate.at !== "string" ||
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(candidate.at) ||
      !validRecordId(candidate.id)
    )
      throw new Error("Invalid history cursor.");
  }
  const page = await actor.store.historyPage<Checkpoint>(
    "checkpoint",
    cursor as { at: string; id: string } | undefined,
  );
  const automatic = page.entries.filter(({ data }) => automaticCapture(data));
  const saved = await actor.store.observationsById(
    automatic.map(({ data }) => observationId(data.id, data.sources[0])),
  );
  const observations = new Map(saved.map(({ id, data }) => [id, data]));
  const read = sourceAccess(actor);
  const visible = new Array<boolean>(page.entries.length).fill(true);
  const summaries = page.entries.map(({ data }) => checkpointSummary(data));
  await forEachBatch(page.entries.map(({ data }, index) => ({ data, index })), async ({ data, index }) => {
    if (!automaticCapture(data)) return;
    const source = data.sources[0];
    if (!(await read(source))) {
      visible[index] = false;
      return;
    }
    const savedVersion = observations.get(observationId(data.id, source));
    summaries[index].activitySource = { kind: source.kind };
    if (savedVersion?.status === "captured") {
      const { title, key } = savedVersion.version;
      summaries[index].name = title + " (" + key + ")";
      summaries[index].activitySource = {
        kind: source.kind, title, taskKey: source.kind === "jira" ? key : undefined,
      };
    }
  });
  return {
    checkpoints: summaries.filter((_, index) => visible[index]),
    hidden: visible.filter((allowed) => !allowed).length,
    next: page.next,
  };
});

command("workspace.checkpointSummary", async (actor, payload): Promise<CheckpointSummary | AgentTaskVersion> => {
  const checkpoint = (
    await required<Checkpoint>(
      actor.store,
      "checkpoint",
      recordId(payload.checkpointId),
    )
  ).data;
  if (payload.includeAgentSources !== true) return checkpointSummary(checkpoint);

  const readable = new Set<string>();
  await forEachBatch(checkpoint.sources, async (source) => {
    if (await canReadSource(actor.client, actor.project, source))
      readable.add(sourceKey(source));
  });
  const ids = checkpoint.sources.filter((source) => readable.has(sourceKey(source))).map((source) => {
    const base = checkpoint.sourceCheckpoints?.[sourceKey(source)] ?? checkpoint.id;
    return observationId(base, source);
  });
  const rows = await actor.store.observationsById(ids);
  const observations = new Map(rows.map(({ id, data }) => [id, data]));
  const readableSources = ids.flatMap((id) => {
    const observation = observations.get(id);
    if (observation?.status !== "captured") return [];
    const { source, key, title } = observation.version;
    return [{ source, key, title }];
  });
  return { ...checkpointSummary(checkpoint), readableSources };
});

command("workspace.openProjectState", async (actor, payload) => {
  const { data: anchor } = await required<Checkpoint>(
    actor.store,
    "checkpoint",
    recordId(payload.captureId),
  );
  if (!anchor.finishedAt || !automaticCapture(anchor))
    throw new UserFacingError("Choose a completed automatic capture from History.");

  const hash = createHash("sha256")
    .update("project-state:" + anchor.id)
    .digest("hex");
  const id = `${hash.slice(0, 8)}-${hash.slice(8, 12)}-${hash.slice(12, 16)}-${hash.slice(16, 20)}-${hash.slice(20, 32)}`;
  const existing = await actor.store.get<Checkpoint>("checkpoint", id);
  if (existing) return checkpointSummary(existing.data);

  const rows = await actor.store.recordedSourceCheckpoints(anchor.finishedAt);
  const sources: SourceRef[] = [];
  const sourceCheckpoints: Record<string, string> = {};
  for (const row of rows.slice(0, projectStateSourceLimit)) {
    const [kind, sourceId] = row.source_key.split(":");
    const source = requireSource({ kind, id: sourceId });
    sources.push(source);
    sourceCheckpoints[sourceKey(source)] = recordId(row.checkpoint_id);
  }
  if (!sources.length)
    throw new UserFacingError("No recorded source versions are available at that time.");
  const saved: Checkpoint = {
    id,
    name: "Recorded project state",
    author: actor.id,
    startedAt: anchor.finishedAt,
    finishedAt: anchor.finishedAt,
    recordedAt: anchor.finishedAt,
    sources,
    sourceCheckpoints,
    limited: rows.length > projectStateSourceLimit,
  };
  await actor.store.insert("checkpoint", id, saved);
  return checkpointSummary(
    (await required<Checkpoint>(actor.store, "checkpoint", id)).data,
  );
});

command("workspace.compareProjectStates", async (actor, payload) => {
  const [before, after] = await Promise.all(
    [payload.baseId, payload.targetId].map(
      async (id) =>
        (await required<Checkpoint>(actor.store, "checkpoint", recordId(id)))
          .data,
    ),
  );
  if (!before.recordedAt || !after.recordedAt)
    throw new UserFacingError("Choose two recorded project states.");
  const older = new Set(before.sources.map(sourceKey));
  const newer = new Set(after.sources.map(sourceKey));
  const sources = new Map(
    [...before.sources, ...after.sources].map((source) => [
      sourceKey(source),
      source,
    ]),
  );
  const result: ProjectStateComparison = { sources: [], unavailable: 0 };
  await forEachBatch([...sources], async ([key, source]) => {
    if (!(await canReadSource(actor.client, actor.project, source))) {
      result.unavailable++;
      return;
    }
    const [a, b] = await Promise.all([
      older.has(key) ? storedObservation(actor, before, source) : null,
      newer.has(key) ? storedObservation(actor, after, source) : null,
    ]);
    const known = b?.status === "captured" ? b : a;
    if (known?.status !== "captured") {
      result.unavailable++;
      return;
    }
    const status =
      (older.has(key) && a?.status !== "captured") ||
      (newer.has(key) && b?.status !== "captured")
        ? "unavailable"
        : !older.has(key)
          ? "only_after"
          : !newer.has(key)
            ? "only_before"
            : a?.status === "captured" &&
                b?.status === "captured" &&
                a.version.version === b.version.version
              ? "same"
              : "changed";
    result.sources.push({
      source,
      label: `${known.version.title} (${known.version.key})`,
      status,
    });
  });
  result.sources.sort((a, b) => a.label.localeCompare(b.label));
  return result;
});

command("workspace.load", async (actor, payload) => {
  const store = actor.store;
  const scope = await store.get<Scope>("scope", scopeId);
  const [checkpoints, branches, proposals, publications, runs] =
    await Promise.all([
      store.recent<Checkpoint>("checkpoint"),
      store.recent<Branch>("branch"),
      store.recent<WorkspaceProposal>("proposal"),
      store.recent<WorkspacePublication>("publication"),
      store.recent<WorkspaceRun>("run"),
    ]);
  const read = sourceAccess(actor);
  const headsPromise = store.branchRevisionHeads(branches.map(({ id }) => id));
  const visibleProposalsPromise = Promise.all(
    proposals.map(async ({ data }) => {
      const visible = (
        await Promise.all(
          data.changes.map((change) => canSeeDraft(change, read)),
        )
      ).every(Boolean);
      return {
        id: data.id,
        name: visible ? data.name : "Review proposal",
        createdAt: data.createdAt,
        ...(visible && { branchId: data.branchId, runId: data.runId }),
      };
    }),
  );
  const knownCheckpoints = new Set(checkpoints.map(({ id }) => id));
  const olderBases = payload.includeBranchVersions === true
    ? store.checkpointsById([...new Set(branches.map(({ data }) => data.checkpointId))]
        .filter((id) => !knownCheckpoints.has(id)))
    : [];
  const [heads, visibleProposals, olderCheckpoints] = await Promise.all([
    headsPromise,
    visibleProposalsPromise,
    olderBases,
  ]);
  // Use the same bounded, readable records that power the workspace summary.
  const visibleBranches = new Map(
    visibleProposals.flatMap(({ id, branchId }) => branchId ? [[id, branchId]] : []),
  );
  const repairs = new Map(branches.map(({ id, data }) => [id, data.repair]));
  const reviewed = new Set<string>();
  const published = new Set<string>();
  const fixed = new Set<string>();
  const verified = new Set<string>();
  for (const { data } of publications) {
    const branchId = visibleBranches.get(data.proposalId);
    if (!branchId) continue;
    const repair = repairs.get(branchId);
    for (const { source, fields, status } of data.steps) {
      for (const field of fields) {
        const edit = sourceKey(source) + ":" + field;
        const key = data.proposalId + ":" + edit;
        reviewed.add(key);
        if (status === "applied" || status === "already_present") {
          verified.add(key);
          const visited = new Set([data.proposalId]);
          let scope = repair;
          while (scope?.field === field && sourceKey(scope.source) === sourceKey(source) &&
            !visited.has(scope.proposalId)) {
            verified.add(scope.proposalId + ":" + edit);
            visited.add(scope.proposalId);
            scope = repairs.get(visibleBranches.get(scope.proposalId) ?? "");
          }
        }
        if (status !== "applied") continue;
        published.add(key);
        if (repair?.field === field && sourceKey(repair.source) === sourceKey(source))
          fixed.add(repair.proposalId + ":" + edit);
      }
    }
  }
  const includeAgentTasks = payload.includeAgentTasks === true;
  let latestAutomaticVersion: Checkpoint | undefined;
  const objectives = new Map<string, string>();
  if (includeAgentTasks) {
    // Only the Agents page needs these summaries. Reuse the permission reads
    // already made for proposals and check task text before returning it.
    const knownBases = new Map([...checkpoints, ...olderCheckpoints].map(({ id, data }) => [id, data]));
    const missingBaseIds = [...new Set(runs.map(({ data }) => data.checkpointId))]
      .filter((id) => !knownBases.has(id));
    const [latestVersion, missingBases] = await Promise.all([
      store.latestAutomaticCheckpoint(),
      store.checkpointsById(missingBaseIds),
    ]);
    latestAutomaticVersion = latestVersion;
    for (const { id, data } of missingBases) knownBases.set(id, data);
    await forEachBatch(runs, async ({ data }) => {
      const base = knownBases.get(data.checkpointId);
      if (!base) return;
      const required = data.sources ?? base.sources;
      if (required.length && (await Promise.all(required.map(read))).every(Boolean))
        objectives.set(data.id, data.objective);
    });
  }
  const appId = getAppContext().appAri?.appId;
  return {
    canManage: actor.canManage,
    ...(includeAgentTasks && { agents: await listAgentActivity(store) }),
    ...(validRecordId(appId) && { mcpAddress: "https://mcp.atlassian.com/forge/" + appId }),
    workKept: { reviewed: reviewed.size, published: published.size, fixed: fixed.size },
    scope: scope
      ? { ...scope.data, sources: actor.canManage ? scope.data.sources : [] }
      : null,
    checkpoints: [...checkpoints, ...olderCheckpoints].map((row) => checkpointSummary(row.data)),
    branches: branches.map(({ data }) => ({
      ...data,
      revision: heads.get(data.id) ?? data.revision,
    })),
    ...(latestAutomaticVersion && { latestAutomaticVersion: checkpointSummary(latestAutomaticVersion) }),
    runs: runs.map(({ data }) => ({
      id: data.id,
      branchId: data.branchId,
      createdAt: data.createdAt,
      ...(objectives.has(data.id) && { objective: objectives.get(data.id) }),
    })),
    proposals: visibleProposals.map((proposal, index) => {
      if (!proposal.runId) return proposal;
      const done = proposals[index].data.changes.every((change) =>
        reviewFields.every((field) =>
          change[field === "priority" ? "priorityId" : field] === undefined ||
          verified.has(proposal.id + ":" + sourceKey(change.source) + ":" + field),
        ),
      );
      return { ...proposal, done };
    }),
    publications: publications.map(({ data }) => ({
      id: data.id,
      proposalId: data.proposalId,
      approvedAt: data.approvedAt,
      steps: data.steps.map((step) => step.status),
    })),
  };
});

command("workspace.initialize", async (actor) => {
  requireAdmin(actor);
  await migrateWorkspace();
  return { ready: true };
});

command("workspace.milestoneSources", async (actor) => {
  const scope = (await actor.store.get<Scope>("scope", scopeId))?.data;
  const sources: MilestoneSource[] = [];
  const selected = scope?.sources ?? [];
  await forEachBatch(selected, async (source) => {
    try {
      if (source.kind === "jira") {
        const issue = await resolveIssue(actor.client, actor.project, source.id, true);
        sources.push({ source, label: issue.key + " · " + issue.fields.summary });
      } else {
        const page = await resolvePage(actor.client, source.id);
        if (typeof page.title === "string" && page.title.trim())
          sources.push({ source, label: page.title });
      }
    } catch {
      // An unavailable source has no viewer-visible name.
    }
  });
  return {
    sources: sources.sort((a, b) => a.label.localeCompare(b.label)),
    unavailable: selected.length - sources.length,
    revision: scope?.revision ?? 0,
  };
});

command("workspace.saveScope", async (actor, payload) => {
  requireAdmin(actor);
  const { issues, pages, revision } = payload;
  if (
    !Array.isArray(issues) ||
    issues.length > workspaceLimits.issues ||
    !Array.isArray(pages) ||
    pages.length > workspaceLimits.pages ||
    (!issues.length && !pages.length) ||
    !issues.every(
      (key) =>
        typeof key === "string" &&
        (validNativeId(key) ||
          /^[A-Z][A-Z0-9_]{0,29}-[1-9]\d{0,11}$/.test(key)),
    ) ||
    !pages.every(validNativeId)
  ) {
    throw new UserFacingError(
      "Choose up to 20 Jira tasks and 5 Confluence pages.",
    );
  }
  const sources: SourceRef[] = [];
  await forEachBatch(issues as string[], async (key) => {
    const issue = await resolveIssue(actor.client, actor.project, key);
    sources.push({ kind: "jira", id: String(issue.id) });
  });
  await forEachBatch(pages as string[], async (id) => {
    await resolvePage(actor.client, id);
    sources.push({ kind: "confluence", id });
  });
  const deduplicated = [
    ...new Map(sources.map((source) => [sourceKey(source), source])).values(),
  ].sort((a, b) => sourceKey(a).localeCompare(sourceKey(b)));
  const current = await actor.store.get<Scope>("scope", scopeId);
  const seq = current?.seq ?? 0;
  if (seq !== revision)
    throw new UserFacingError("The source list changed. Reload it before saving.");
  const scope = { sources: deduplicated, revision: seq + 1 };
  const saved = current
    ? await actor.store.replace("scope", scopeId, seq, scope)
    : await actor.store.insert("scope", scopeId, scope);
  if (!saved)
    throw new UserFacingError("The source list changed. Reload it before saving.");
  return scope;
});

export async function saveProjectCheckpoint(
  actor: Actor,
  payload: Record<string, unknown>,
  sources?: SourceRef[],
) {
  const id = recordId(payload.requestId);
  const name = requireName(payload.name);
  if (/^Automatic (Jira|Confluence) capture$/i.test(name))
    throw new UserFacingError("Choose a different name for this snapshot.");
  return saveCheckpoint(
    actor,
    id,
    name,
    sources ??
      (await required<Scope>(actor.store, "scope", scopeId)).data.sources,
  );
}

export async function saveCapturedCheckpoint(
  actor: Actor,
  id: string,
  name: string,
  captured: SourceVersion[],
) {
  const versions = new Map(
    captured.map((item) => [sourceKey(item.source), item]),
  );
  return saveCheckpoint(
    actor,
    id,
    name,
    captured.map(({ source }) => source),
    versions,
  );
}

async function saveCheckpoint(
  actor: Actor,
  id: string,
  name: string,
  sources: SourceRef[],
  captured?: Map<string, SourceVersion>,
) {
  const initial: Checkpoint = {
    id,
    name,
    startedAt: new Date().toISOString(),
    author: actor.id,
    sources,
  };
  await actor.store.insert("checkpoint", id, initial);
  const existing = await required<Checkpoint>(actor.store, "checkpoint", id);
  const checkpoint = existing.data;
  if (
    checkpoint.author !== actor.id ||
    checkpoint.name !== name ||
    (captured && JSON.stringify(checkpoint.sources) !== JSON.stringify(sources))
  )
    throw new UserFacingError("This capture request is already in use.");
  if (checkpoint.finishedAt) return checkpointSummary(checkpoint);
  await forEachBatch(checkpoint.sources, async (source) => {
    const key = observationId(id, source);
    if (await actor.store.get("observation", key)) return;
    const version = captured?.get(sourceKey(source));
    await actor.store.insert(
      "observation",
      key,
      version ? { status: "captured", version } : await observe(actor, source),
      id,
    );
  });
  await actor.store.replace("checkpoint", id, existing.seq, {
    ...checkpoint,
    finishedAt: new Date().toISOString(),
  });
  return checkpointSummary(
    (await required<Checkpoint>(actor.store, "checkpoint", id)).data,
  );
}
command("workspace.capture", async (actor, payload) => {
  if (payload.scopeRevision === undefined) return saveProjectCheckpoint(actor, payload);
  requireAdmin(actor);
  const { data: scope } = await required<Scope>(actor.store, "scope", scopeId);
  if (scope.revision !== payload.scopeRevision)
    throw new UserFacingError("The snapshot selection changed. Close and reopen this dialog before saving.");
  return saveProjectCheckpoint(actor, payload, scope.sources);
});

command("workspace.exportCheckpoint", async (actor, payload) => {
  const checkpoint = (
    await required<Checkpoint>(
      actor.store,
      "checkpoint",
      recordId(payload.checkpointId),
    )
  ).data;
  const entries = [];
  let unavailable = 0;
  for (const source of checkpoint.sources) {
    const entry = await observation(actor, checkpoint, source);
    if (entry.status === "captured") entries.push(entry.version);
    else unavailable++;
  }
  return {
    format: "kinlet.project-checkpoint.v1",
    checkpoint: checkpointSummary(checkpoint),
    entries,
    unavailable,
  };
});

export async function observation(
  actor: Actor,
  checkpoint: Checkpoint,
  source: SourceRef,
): Promise<Observation> {
  if (!checkpoint.sources.some((item) => sourceKey(item) === sourceKey(source)))
    return { status: "unavailable" };
  if (!(await canReadSource(actor.client, actor.project, source)))
    return { status: "unavailable" };
  const stored = await storedObservation(actor, checkpoint, source);
  if (stored?.status !== "captured") return stored ?? { status: "pending" };
  // A historical relationship can reveal a ticket whose permissions later changed.
  const { related: _related, ...version } = stored.version;
  return { status: "captured", version };
}

command("workspace.compare", async (actor, payload) => {
  const source = requireSource(payload.source);
  const base = (
    await required<Checkpoint>(
      actor.store,
      "checkpoint",
      recordId(payload.baseId),
    )
  ).data;
  const current = payload.currentId
    ? (
        await required<Checkpoint>(
          actor.store,
          "checkpoint",
          recordId(payload.currentId),
        )
      ).data
    : null;
  if (!base.sources.some((item) => sourceKey(item) === sourceKey(source)))
    throw new UserFacingError("This source is outside the selected checkpoint.");
  const [saved, target] = await Promise.all([
    observation(actor, base, source),
    current ? observation(actor, current, source) : observe(actor, source),
  ]);
  return { saved, current: target };
});

export async function createWorkspaceBranch(
  actor: Actor,
  payload: Record<string, unknown>,
  metadata: Pick<
    Branch,
    | "predecessorId"
    | "reversalOf"
    | "requiredEdits"
    | "repair"
    | "origin"
    | "reviewTemplate"
  > = {},
) {
  const id = recordId(payload.requestId);
  const checkpointId = recordId(payload.checkpointId);
  const name = requireName(payload.name);
  const base = (
    await required<Checkpoint>(actor.store, "checkpoint", checkpointId)
  ).data;
  if (!base.finishedAt)
    throw new UserFacingError(
      "Finish capturing the checkpoint before creating a branch.",
    );
  const branch: Branch = {
    id,
    checkpointId,
    name,
    createdAt: new Date().toISOString(),
    revision: 0,
    ...metadata,
  };
  await actor.store.insert("branch", id, branch);
  const { data } = await required<Branch>(actor.store, "branch", id);
  if (data.name !== name || data.checkpointId !== checkpointId)
    throw new UserFacingError("This branch request is already in use.");
  return data;
}
command("workspace.createBranch", createWorkspaceBranch);

export async function branchState(actor: Actor, id: string) {
  const branch = (await required<Branch>(actor.store, "branch", id)).data;
  const base = (
    await required<Checkpoint>(actor.store, "checkpoint", branch.checkpointId)
  ).data;
  const [head] = await actor.store.revisions<StoredRevision>("revision", id);
  return { branch, base, head: head?.data };
}

async function repairEvidenceContext(
  actor: Actor,
  repair: RepairScope,
  base: Checkpoint,
): Promise<RepairEvidence | undefined> {
  const original = await actor.store.get<WorkspaceProposal>(
    "proposal",
    repair.proposalId,
  );
  const change = original?.data.changes.find(
    (item) => sourceKey(item.source) === sourceKey(repair.source),
  );
  const citations =
    change?.citations?.[repair.field]?.filter(({ required }) => required) ?? [];
  // Use the repair's saved versions so a later source edit cannot change
  // which requirement we suggest. observation also checks current access.
  const reads = new Map<string, Promise<Observation>>();
  const readRepairVersion = async (source: SourceRef) => {
    const key = sourceKey(source);
    const saved = reads.get(key) ?? observation(actor, base, source);
    reads.set(key, saved);
    const result = await saved;
    return result.status === "captured" ? result.version : undefined;
  };
  const findings = await checkCitations(citations, readRepairVersion);
  if (findings.some(({ status }) => status === "unavailable")) return;
  const changed = citations.filter(
    (_, index) => findings[index].status !== "current",
  );
  const suggested = changed[0]?.source;
  if (
    !suggested ||
    changed.some(({ source }) => sourceKey(source) !== sourceKey(suggested))
  )
    return;
  const changedFindings = findings.filter(({ status }) => status !== "current");
  const originalBase = changedFindings.length === 1 &&
    changedFindings[0].status === "changed" &&
    original &&
    await actor.store.get<Checkpoint>("checkpoint", original.data.checkpointId);
  const excerpt = originalBase && await changedCitationExcerpts(
    (source) => observation(actor, originalBase.data, source),
    readRepairVersion,
  )(changedFindings[0]);
  return {
    source: suggested,
    earlierQuotes: changed.map(({ quote, version }) => ({ quote, version })),
    ...(excerpt && excerpt.currentQuote && { suggestedQuote: excerpt.currentQuote }),
  };
}

command("workspace.branch", async (actor, payload) => {
  const { branch, base, head } = await branchState(
    actor,
    recordId(payload.branchId),
  );
  const accessible = new Set<string>();
  const read = sourceAccess(actor);
  if (head) {
    await forEachBatch(head.changes, async (change) => {
      if (await canSeeDraft(change, read))
        accessible.add(sourceKey(change.source));
    });
  }
  const repair = branch.repair;
  const [revisions, repairEvidence] = await Promise.all([
    actor.store.revisionList("revision", branch.id),
    repair && accessible.has(sourceKey(repair.source))
      ? repairEvidenceContext(actor, repair, base)
      : undefined,
  ]);
  return {
    branch: { ...branch, revision: head?.revision ?? 0 },
    base: checkpointSummary(base),
    changes:
      head?.changes.filter(({ source }) => accessible.has(sourceKey(source))) ??
      [],
    revisions: revisions.map((row) => ({
      revision: row.seq,
      createdAt: row.ordered_at,
    })),
    ...(repairEvidence && { repairEvidence }),
  };
});

command("workspace.revision", async (actor, payload) => {
  const id = recordId(payload.branchId);
  const revision = payload.revision;
  if (
    typeof revision !== "number" ||
    !Number.isSafeInteger(revision) ||
    revision < 1
  )
    throw new UserFacingError("Choose an available branch revision.");
  const record = (
    await required<StoredRevision>(actor.store, "revision", id + ":" + revision)
  ).data;
  const changes: DraftChange[] = [];
  const read = sourceAccess(actor);
  await forEachBatch(record.changes, async (change) => {
    if (await canSeeDraft(change, read)) changes.push(change);
  });
  return { revision, changes };
});

function changeFrom(raw: unknown): DraftChange {
  if (!raw || typeof raw !== "object")
    throw new UserFacingError("Choose a source and enter draft wording.");
  const {
    source: value,
    title,
    body,
    priorityId,
  } = raw as Partial<DraftChange>;
  const source = requireSource(value);
  if (
    (title !== undefined &&
      (typeof title !== "string" || !title.trim() || title.length > 255)) ||
    (body !== undefined && typeof body !== "string") ||
    (priorityId !== undefined &&
      (source.kind !== "jira" || !validNativeId(priorityId)))
  )
    throw new UserFacingError("Enter valid draft wording or a Jira priority ID.");
  const change = {
    source,
    ...(title !== undefined && { title: title.trim() }),
    ...(body !== undefined && { body }),
    ...(priorityId !== undefined && { priorityId }),
  };
  if (!fitsWorkspace(change, workspaceLimits.draftBytes))
    throw new UserFacingError("This draft is too large to save.");
  return change;
}

export function validateRepairChange(branch: Branch, change: DraftChange) {
  const scope = branch.repair;
  if (!scope) return;
  const edited = reviewFields.filter(
    (field) =>
      change[field === "priority" ? "priorityId" : field] !== undefined,
  );
  if (
    sourceKey(change.source) !== sourceKey(scope.source) ||
    edited.length !== 1 ||
    edited[0] !== scope.field
  )
    throw new UserFacingError("This repair can edit only its assigned record and field.");
}

export async function saveWorkspaceDraft(
  actor: Actor,
  payload: Record<string, unknown>,
) {
  const id = recordId(payload.branchId);
  const requestId = recordId(payload.requestId);
  const { branch, base, head } = await branchState(actor, id);
  const revision = head?.revision ?? 0;
  const change = changeFrom(payload.change);
  validateRepairChange(branch, change);
  if ((await observation(actor, base, change.source)).status !== "captured")
    throw new UserFacingError("This source is unavailable in the branch checkpoint.");
  const previousChange = head?.changes.find(
    (item) => sourceKey(item.source) === sourceKey(change.source),
  );
  if (
    previousChange &&
    !(await canSeeDraft(previousChange, sourceAccess(actor)))
  )
    throw new UserFacingError("The existing draft depends on an unavailable source.");
  await validateDraftEvidence(
    change,
    payload.change as Partial<DraftChange>,
    base,
    (checkpoint, source) => observation(actor, checkpoint, source),
  );
  if (head?.requestId === requestId && head.author === actor.id)
    return { revision };
  if (payload.expectedRevision !== revision)
    throw new UserFacingError(
      "A newer draft revision exists. Refresh the branch and review your wording before saving.",
    );
  const changes = (head?.changes ?? []).filter(
    ({ source }) => sourceKey(source) !== sourceKey(change.source),
  );
  if (
    change.title !== undefined ||
    change.body !== undefined ||
    change.priorityId !== undefined
  )
    changes.push(change);
  if (!fitsWorkspace(changes, workspaceLimits.draftBytes))
    throw new UserFacingError("This branch draft is too large to save.");
  const next: StoredRevision = {
    revision: revision + 1,
    author: actor.id,
    createdAt: new Date().toISOString(),
    requestId,
    changes,
  };
  const key = branch.id + ":" + next.revision;
  const written = await actor.store.insert(
    "revision",
    key,
    next,
    branch.id,
    next.revision,
  );
  if (!written) {
    const existing = await required<StoredRevision>(
      actor.store,
      "revision",
      key,
    );
    if (
      existing.data.requestId !== requestId ||
      existing.data.author !== actor.id
    )
      throw new UserFacingError(
        "A newer draft revision exists. Refresh the branch before saving.",
      );
  }
  return { revision: next.revision };
}
command("workspace.saveDraft", saveWorkspaceDraft);

export { migrateWorkspace };
