import { UserFacingError } from "../domain/workspace-errors";
import { route } from "@forge/api";
import {
  requireSource,
  sourceKey,
  validRecordId,
  type Checkpoint,
  type DecisionRecheck,
  type DecisionRecheckPage,
  type PublicationStep,
  type PublishedEvidenceCheck,
  type SourceRef,
  type WorkspaceProposal,
  type WorkspacePublication,
} from "../domain/workspace";
import {
  canSeeDraft,
  checkCitations,
  currentSources,
  sourceAccess,
} from "./workspace-evidence";
import { operationId, startFollowUp } from "./workspace-follow-up";
import {
  command,
  forEachBatch,
  recordId,
  required,
  type Actor,
} from "./workspace-resolver";

command(
  "workspace.checkPublishedEvidence",
  async (actor, payload): Promise<PublishedEvidenceCheck> => {
    const { data } = await required<WorkspacePublication>(
      actor.store,
      "publication",
      recordId(payload.publicationId),
    );
    const index = payload.step;
    const step =
      typeof index === "number" && Number.isSafeInteger(index)
        ? data.steps[index]
        : undefined;
    if (
      !step?.citations?.length ||
      (step.status !== "applied" && step.status !== "already_present") ||
      !(await canSeeDraft(
        { source: step.source, citations: { body: step.citations } },
        sourceAccess(actor),
      ))
    )
      throw new UserFacingError(
        "The published edit or its supporting evidence is unavailable.",
      );

    const [evidence, proposal] = await Promise.all([
      checkCitations(step.citations, currentSources(actor)),
      actor.store.get<WorkspaceProposal>("proposal", data.proposalId),
    ]);
    return {
      checkedAt: new Date().toISOString(),
      checkpointId: proposal?.data.checkpointId,
      evidence,
    };
  },
);

function relevantCitations(step: PublicationStep, source: SourceRef) {
  if (
    step.source.kind !== "jira" ||
    step.fields.length !== 1 ||
    (step.status !== "applied" && step.status !== "already_present")
  )
    return [];
  return (step.citations ?? []).filter(
    (citation) => sourceKey(citation.source) === sourceKey(source),
  );
}

async function recheckSource(actor: Actor, payload: Record<string, unknown>) {
  const source = requireSource(payload.source);
  const { data: checkpoint } = await required<Checkpoint>(
    actor.store,
    "checkpoint",
    recordId(payload.checkpointId),
  );
  if (
    !checkpoint.finishedAt ||
    source.kind !== "confluence" ||
    !checkpoint.sources.some(
      (candidate) => sourceKey(candidate) === sourceKey(source),
    )
  )
    throw new UserFacingError("Choose a saved Confluence page from this project.");
  return source;
}

command(
  "workspace.recheckDecisions",
  async (actor, payload): Promise<DecisionRecheckPage> => {
    const source = await recheckSource(actor, payload);
    const cursor = payload.cursor as { at?: unknown; id?: unknown } | undefined;
    if (
      cursor !== undefined &&
      (!cursor ||
        typeof cursor.at !== "string" ||
        !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(cursor.at) ||
        !validRecordId(cursor.id))
    )
      throw new Error("Invalid review cursor.");

    const read = currentSources(actor);
    const current = await read(source);
    if (!current) return { hits: [], next: null, sourceUnavailable: true };
    if (cursor && payload.sourceVersion !== current.version)
      throw new UserFacingError("The page changed again. Check past approvals again.");
    const page = await actor.store.publicationsCiting(
      source,
      cursor as { at: string; id: string } | undefined,
    );
    const access = sourceAccess(actor);
    const users = new Map<string, Promise<string | undefined>>();
    function approver(id: string) {
      if (id === actor.id) return Promise.resolve("you");
      if (!users.has(id))
        users.set(
          id,
          actor.client
            .requestJira(route`/rest/api/3/user?accountId=${id}`)
            .then((response) => (response.ok ? response.json() : undefined))
            .then((user) =>
              typeof user?.displayName === "string"
                ? user.displayName
                : undefined,
            )
            .catch(() => undefined),
        );
      return users.get(id);
    }
    const hits = new Map<string, DecisionRecheck[]>();
    await forEachBatch(page.entries, async ({ data }) => {
      const rows: DecisionRecheck[] = [];
      for (const [index, step] of data.steps.entries()) {
        const refs = relevantCitations(step, source);
        if (
          !refs.length ||
          !(await canSeeDraft(
            { source: step.source, citations: { body: step.citations } },
            access,
          ))
        )
          continue;
        if (step.approvalVersions?.[sourceKey(source)] === current.version)
          continue;
        const evidence = (await checkCitations(refs, read)).filter(
          (citation) =>
            citation.status !== "current" ||
            citation.savedVersion !== citation.version,
        );
        if (!evidence.length) continue;
        const task = await read(step.source);
        if (!task) continue;
        rows.push({
          publicationId: data.id,
          step: index,
          task: step.source,
          taskKey: task.key,
          title: task.title,
          field: step.fields[0],
          approvedAt: data.approvedAt,
          evidence,
        });
      }
      if (rows.length) {
        const [proposal, name] = await Promise.all([
          actor.store.get<WorkspaceProposal>("proposal", data.proposalId),
          approver(data.approver),
        ]);
        hits.set(
          data.id,
          rows.map((row) => ({
            ...row,
            baseId: proposal?.data.checkpointId,
            approver: name,
          })),
        );
      }
    });
    return {
      hits: page.entries.flatMap(({ id }) => hits.get(id) ?? []),
      next: page.next,
      sourceVersion: current.version,
    };
  },
);

command("workspace.followUpRecheck", async (actor, payload) => {
  const source = await recheckSource(actor, payload);
  const publicationId = recordId(payload.publicationId);
  const { data } = await required<WorkspacePublication>(
    actor.store,
    "publication",
    publicationId,
  );
  const index = payload.step;
  const step =
    typeof index === "number" && Number.isInteger(index)
      ? data.steps[index]
      : undefined;
  if (
    !step ||
    !relevantCitations(step, source).length ||
    !(await canSeeDraft(
      { source: step.source, citations: { body: step.citations } },
      sourceAccess(actor),
    ))
  )
    throw new UserFacingError("This approved edit or its evidence is unavailable.");
  const id = operationId(actor, recordId(payload.requestId), "recheck", [
    publicationId,
    index,
    source,
  ]);
  const existing = await actor.store.get("branch", id);
  if (existing) return { id };
  const read = currentSources(actor);
  const [task, page] = await Promise.all([read(step.source), read(source)]);
  if (!task || !page)
    throw new UserFacingError(
      "Reopen the task and its requirements before starting a follow-up.",
    );
  await startFollowUp(
    actor,
    id,
    "Recheck " +
      task.key +
      " " +
      (step.fields[0] === "body" ? "description" : step.fields[0]),
    [task, page],
    [],
    { predecessorId: data.proposalId },
  );
  return { id };
});
