import { UserFacingError } from "../domain/workspace-errors";
import {
  contextFormat,
  sessionFormat,
  sessionEventTypes,
  validNativeId,
  requireSource,
  sourceKey,
  type BranchRevision,
  type Checkpoint,
  type SessionEvent,
  type SessionExport,
  type SourceVersion,
  type WorkspaceQuestion,
  type WorkspaceRun,
  type WorkspaceProposal,
} from "../domain/workspace";
import { plainText } from "../platform/atlassian-text";
import { recordAgentActivity } from "./agent-activity";
import {
  authorizeProject,
  branchState,
  command,
  forEachBatch,
  observation,
  recordId,
  required,
  saveWorkspaceDraft,
  type Actor,
} from "./workspace-resolver";
import {
  searchProjectApprovals,
  submitWorkspaceProposal,
} from "./workspace-publication";
import { fitsWorkspace } from "./workspace-sources";
import { readDecisionFollowUps } from "./workspace-decision-impact";
import { canSeeDraft, sourceAccess } from "./workspace-evidence";
import { branchBitbucket, readOrigin } from "./workspace-follow-up";
import { getTemplate } from "./workspace-templates";

function boundedText(value: unknown, max: number, allowEmpty = false) {
  if (
    typeof value !== "string" ||
    (!allowEmpty && !value.trim()) ||
    value.length > max
  )
    throw new UserFacingError("Enter text within the displayed length limit.");
  return value.trim();
}

export async function openRun(actor: Actor, payload: Record<string, unknown>) {
  const id = recordId(payload.requestId);
  const branchId = recordId(payload.branchId);
  const objective = boundedText(payload.objective, 1000);
  const instructions = boundedText(payload.instructions ?? "", 4000, true);
  const { base, branch, head } = await branchState(actor, branchId);
  const existing = await actor.store.get<WorkspaceRun>("run", id);
  if (existing) {
    if (
      existing.data.author !== actor.id ||
      existing.data.branchId !== branchId ||
      existing.data.objective !== objective ||
      existing.data.instructions !== instructions ||
      (existing.data.template?.id ?? "") !==
        (branch.reviewTemplate?.id ?? payload.templateId ?? "") ||
      existing.data.revision !== payload.expectedRevision
    )
      throw new UserFacingError("This run request is already in use.");
    return { id };
  }
  const [template, bitbucket] = await Promise.all([
    branch.reviewTemplate ?? getTemplate(actor, payload.templateId),
    branchBitbucket(actor, branchId),
  ]);
  const revision = head?.revision ?? 0;
  if (payload.expectedRevision !== revision)
    throw new UserFacingError("Refresh the branch before preparing a context pack.");
  const visible = new Set<string>();
  await forEachBatch(base.sources, async (source) => {
    if ((await observation(actor, base, source)).status === "captured")
      visible.add(sourceKey(source));
  });
  const readableSources = base.sources.filter((source) =>
    visible.has(sourceKey(source)),
  );
  if (!readableSources.length)
    throw new UserFacingError("Capture at least one accessible source for this run.");
  await actor.store.insert("run", id, {
    id,
    branchId,
    checkpointId: base.id,
    revision,
    author: actor.id,
    objective,
    instructions,
    sources: readableSources,
    ...(template && { template }),
    ...(bitbucket && { bitbucket }),
    createdAt: new Date().toISOString(),
  } satisfies WorkspaceRun);
  return { id };
}
command("workspace.openRun", openRun);

async function loadRun(actor: Actor, id: unknown) {
  return (await required<WorkspaceRun>(actor.store, "run", recordId(id))).data;
}

async function ownedRun(actor: Actor, id: unknown) {
  const run = await loadRun(actor, id);
  if (run.author !== actor.id)
    throw new UserFacingError("Open a run owned by your Atlassian account.");
  return run;
}

async function readContext(actor: Actor, payload: Record<string, unknown>) {
  const run = await ownedRun(actor, payload.runId);
  const base = (
    await required<Checkpoint>(actor.store, "checkpoint", run.checkpointId)
  ).data;
  if (!payload.source) {
    const visible: SourceVersion[] = [];
    await forEachBatch(run.sources ?? base.sources, async (source) => {
      const old = await observation(actor, base, source);
      if (old.status === "captured") visible.push(old.version);
    });
    const sources = visible.map(({ source, title, version }) => ({
      source,
      title: title.slice(0, 255),
      version,
    }));
    sources.sort((a, b) =>
      sourceKey(a.source).localeCompare(sourceKey(b.source)),
    );
    const decision = await readDecisionFollowUps(
      actor,
      run.branchId,
      base,
      visible,
    );
    const { branch } = await branchState(actor, run.branchId);
    const reusedDecision = await readOrigin(actor, branch.origin);
    const scope = branch.repair;
    const parent =
      scope &&
      (await actor.store.get<WorkspaceProposal>("proposal", scope.proposalId));
    const previous =
      scope &&
      parent?.data.changes.find(
        (change) => sourceKey(change.source) === sourceKey(scope.source),
      );
    const repair =
      scope &&
      previous &&
      sources.some(
        ({ source }) => sourceKey(source) === sourceKey(scope.source),
      ) &&
      (await canSeeDraft(previous, sourceAccess(actor)))
        ? {
            ...scope,
            previousDraft:
              previous[scope.field === "priority" ? "priorityId" : scope.field],
          }
        : undefined;
    return {
      format: contextFormat,
      projectId: actor.project,
      run: { ...run, sources: sources.map(({ source }) => source) },
      sources,
      ...(base.recordedAt && { recordedAt: base.recordedAt }),
      unavailable: base.sources.length - sources.length,
      ...(decision && { decision }),
      ...(reusedDecision && { reusedDecision }),
      ...(repair && { repair }),
    };
  }
  const source = requireSource(payload.source);
  if (
    !(run.sources ?? base.sources).some(
      (item) => sourceKey(item) === sourceKey(source),
    )
  )
    return { status: "unavailable" };
  const saved = await observation(actor, base, source);
  if (saved.status !== "captured") return { status: "unavailable" };
  const revision =
    run.revision > 0
      ? (
          await required<BranchRevision>(
            actor.store,
            "revision",
            run.branchId + ":" + run.revision,
          )
        ).data
      : undefined;
  const candidate = revision?.changes.find(
    (change) => sourceKey(change.source) === sourceKey(source),
  );
  const draft =
    payload.sourceView !== "checkpoint" &&
    candidate &&
    (await canSeeDraft(candidate, sourceAccess(actor)))
      ? candidate
      : undefined;
  const body = draft?.body ?? plainText(saved.version.body);

  const from =
    typeof payload.offset === "number" &&
    Number.isSafeInteger(payload.offset) &&
    payload.offset >= 0
      ? payload.offset
      : 0;
  const end = Math.min(body.length, from + 3500);
  return {
    status: "captured",
    title: draft?.title ?? saved.version.title,
    version: saved.version.version,
    draft: !!draft,
    ...(draft?.citations && { citations: draft.citations }),
    body: body.slice(from, end),
    nextOffset: end < body.length ? end : null,
  };
}
command("workspace.context", readContext);

async function canViewRun(actor: Actor, run: WorkspaceRun) {
  const base = (
    await required<Checkpoint>(actor.store, "checkpoint", run.checkpointId)
  ).data;
  let allowed = true;
  await forEachBatch(run.sources ?? base.sources, async (source) => {
    if ((await observation(actor, base, source)).status !== "captured")
      allowed = false;
  });
  return allowed;
}

type SavedSession = SessionExport & { importedAt?: string };
type SessionPolicy = { days: number | null };
async function retention(actor: Actor) {
  return (
    (await actor.store.get<SessionPolicy>("settings", "session-retention"))
      ?.data ?? { days: null }
  );
}
function expired(session: SavedSession, days: number | null) {
  return (
    days !== null &&
    session.importedAt !== undefined &&
    Date.parse(session.importedAt) < Date.now() - days * 86_400_000
  );
}

async function expiredSessionRows(actor: Actor, days: number | null) {
  if (days === null) return [];
  const cutoff = new Date(Date.now() - days * 86_400_000).toISOString();
  const rows = await actor.store.recent<SavedSession>("session", cutoff, 6);
  return rows.filter(({ data }) => expired(data, days));
}

command("workspace.retention", async (actor) => {
  const policy = await retention(actor);
  return {
    ...policy,
    hasExpired: actor.canManage && (await expiredSessionRows(actor, policy.days)).length > 0,
  };
});

command("workspace.saveRetention", async (actor, payload) => {
  if (!actor.canManage)
    throw new UserFacingError("A project or Jira administrator manages retention.");
  const days = payload.days;
  if (days !== null && days !== 30 && days !== 90 && days !== 365)
    throw new UserFacingError("Choose a valid session retention period.");
  const before = await actor.store.get<SessionPolicy>(
    "settings",
    "session-retention",
  );
  const value = { days };
  const hasExpired = (await expiredSessionRows(actor, days)).length > 0;
  const saved = before
    ? await actor.store.replace(
        "settings",
        "session-retention",
        before.seq,
        value,
      )
    : await actor.store.insert("settings", "session-retention", value);
  if (!saved) throw new UserFacingError("Retention changed. Refresh before saving.");
  return { ...value, hasExpired };
});

command("workspace.removeSession", async (actor, payload) => {
  const run = await loadRun(actor, payload.runId);
  if (!actor.canManage && run.author !== actor.id)
    throw new UserFacingError(
      "Only the run owner or a project administrator can remove this session.",
    );
  const row = await actor.store.get<SavedSession>("session", run.id);
  if (row) await actor.store.remove("session", run.id, row.data);
  return { removed: true };
});

command("workspace.removeExpiredSessions", async (actor) => {
  if (!actor.canManage)
    throw new UserFacingError("A project or Jira administrator manages retention.");
  const { days } = await retention(actor);
  const rows = await expiredSessionRows(actor, days);
  for (const row of rows) await actor.store.remove("session", row.id, row.data);
  return { count: rows.length };
});

command("workspace.run", async (actor, payload) => {
  const run = await loadRun(actor, payload.runId);
  const own = run.author === actor.id;
  const visible = await canViewRun(actor, run);
  if (!visible)
    return {
      run: { id: run.id, branchId: run.branchId, createdAt: run.createdAt },
      own,
      visible,
    };
  const savedSession = (await actor.store.get<SavedSession>("session", run.id))
    ?.data;
  const session =
    savedSession && !expired(savedSession, (await retention(actor)).days)
      ? savedSession
      : undefined;
  const questions = (
    await actor.store.revisions<WorkspaceQuestion>("question", run.id, 25)
  ).map((row) => row.data);
  return {
    run,
    session,
    own,
    visible,
    questions,
    canRemove: own || actor.canManage,
  };
});

command("workspace.importSession", async (actor, payload) => {
  const run = await ownedRun(actor, payload.runId);
  if (!(await canViewRun(actor, run)))
    throw new UserFacingError(
      "You need access to the run’s captured sources to share this session.",
    );
  const value = payload.session as Partial<SessionExport> | undefined;
  if (
    !value ||
    value.format !== sessionFormat ||
    value.runId !== run.id ||
    typeof value.threadId !== "string" ||
    value.threadId.length > 100 ||
    !value.threadId ||
    !Array.isArray(value.events) ||
    value.events.length > 200 ||
    !fitsWorkspace(value, 96 * 1024)
  )
    throw new UserFacingError(
      "Choose a Kinlet session export for this run, up to 96 KB and 200 events.",
    );
  const events = value.events.map((event: SessionEvent) => {
    if (
      !event ||
      !sessionEventTypes.includes(event.kind) ||
      typeof event.at !== "string" ||
      !Number.isFinite(Date.parse(event.at)) ||
      (event.text !== undefined &&
        (typeof event.text !== "string" || event.text.length > 4000))
    )
      throw new UserFacingError("The session export contains an unsupported event.");
    return {
      kind: event.kind,
      at: new Date(event.at).toISOString(),
      ...(event.text && { text: event.text }),
    };
  });
  const session = {
    format: sessionFormat,
    runId: run.id,
    threadId: value.threadId,
    importedAt: new Date().toISOString(),
    events,
  };
  const current = await actor.store.get<SessionExport>("session", run.id);
  if (current && current.data.threadId !== value.threadId)
    throw new UserFacingError("This run already has a different Codex session.");
  const saved = current
    ? await actor.store.replace("session", run.id, current.seq, session)
    : await actor.store.insert("session", run.id, session);
  if (!saved)
    throw new UserFacingError(
      "The saved session changed. Reopen this run before importing again.",
    );
  return { count: events.length };
});

command("workspace.ask", async (actor, payload) => {
  const run = await ownedRun(actor, payload.runId);
  if (!(await canViewRun(actor, run)))
    throw new UserFacingError("The run’s sources are unavailable.");
  const id = recordId(payload.requestId);
  const question = boundedText(payload.question, 600);
  await actor.store.insert(
    "question",
    id,
    {
      id,
      runId: run.id,
      createdAt: new Date().toISOString(),
      question,
    } satisfies WorkspaceQuestion,
    run.id,
  );
  return { id };
});
command("workspace.answer", async (actor, payload) => {
  const id = recordId(payload.questionId);
  const row = await required<WorkspaceQuestion>(actor.store, "question", id);
  const run = await loadRun(actor, row.data.runId);
  if (!(await canViewRun(actor, run)))
    throw new UserFacingError("The run’s sources are unavailable.");
  if (
    row.data.answer ||
    !(await actor.store.replace("question", id, row.seq, {
      ...row.data,
      answer: boundedText(payload.answer, 600),
    }))
  )
    throw new UserFacingError("Someone already answered this question. Refresh the run.");
  return { id };
});

export async function openQuestions(actor: Actor) {
  const result: WorkspaceQuestion[] = [];
  for (const { data } of await actor.store.recent<WorkspaceQuestion>(
    "question",
  )) {
    if (
      !data.answer &&
      (await canViewRun(actor, await loadRun(actor, data.runId)))
    )
      result.push(data);
  }
  return result;
}

type ToolContext = { principal?: { accountId: string } };

async function fromTool(
  payload: Record<string, unknown>,
  context: ToolContext | undefined,
  work: (actor: Actor) => Promise<unknown>,
) {
  try {
    const id = context?.principal?.accountId;
    if (!validNativeId(payload.projectId) || typeof id !== "string" || !id)
      throw new UserFacingError(
        "Use the project ID from Kinlet and sign in with your Atlassian account.",
      );
    const actor = await authorizeProject(payload.projectId, id);
    return JSON.stringify(await work(actor));
  } catch (error) {
    return JSON.stringify({
      error:
        error instanceof Error
          ? error.message
          : "Unable to access the project workspace.",
    });
  }
}

export function toolOpenRun(
  payload: Record<string, unknown> = {},
  context?: ToolContext,
) {
  return fromTool(payload, context, (actor) =>
    openRun(actor, {
      ...payload,
      expectedRevision: Number(payload.expectedRevision),
    }),
  );
}

export function toolReadContext(
  payload: Record<string, unknown> = {},
  context?: ToolContext,
) {
  return fromTool(payload, context, async (actor) => {
    const result = await readContext(actor, {
      ...payload,
      offset: Number(payload.offset),
      source: payload.sourceKind && {
        kind: payload.sourceKind,
        id: payload.sourceId,
      },
    });
    // Every request starts by reading its context without a source.
    if (!payload.sourceKind)
      await recordAgentActivity(actor.store, recordId(payload.runId), payload.agentName);
    return result;
  });
}

export function toolSaveDraft(
  payload: Record<string, unknown> = {},
  context?: ToolContext,
) {
  return fromTool(payload, context, async (actor) => {
    const run = await ownedRun(actor, payload.runId);
    if (
      typeof payload.changeJson !== "string" ||
      payload.changeJson.length > 128 * 1024
    )
      throw new UserFacingError(
        "Supply a JSON draft change within the workspace size limit.",
      );
    const change = JSON.parse(payload.changeJson);
    if (
      change && typeof change === "object" &&
      (Object.hasOwn(change, "fields") || Object.hasOwn(change, "draft"))
    )
      throw new UserFacingError(
        "Put title, body and priorityId at the top level of changeJson, not inside a fields object.",
      );
    return saveWorkspaceDraft(actor, {
      ...payload,
      branchId: run.branchId,
      expectedRevision: Number(payload.expectedRevision),
      change,
    });
  });
}

export function toolSubmitProposal(
  payload: Record<string, unknown> = {},
  context?: ToolContext,
) {
  return fromTool(payload, context, async (actor) => {
    const run = await ownedRun(actor, payload.runId);
    return submitWorkspaceProposal(
      actor,
      {
        ...payload,
        branchId: run.branchId,
        expectedRevision: Number(payload.expectedRevision),
      },
      run.id,
    );
  });
}

export function toolSearchApprovals(
  payload: Record<string, unknown> = {},
  context?: ToolContext,
) {
  return fromTool(payload, context, (actor) =>
    searchProjectApprovals(actor, payload),
  );
}
