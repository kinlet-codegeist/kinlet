import { route } from "@forge/api";
import {
  sourceKey,
  type Checkpoint,
  type HistoryChange,
  type SourceRef,
  type WorkspaceProposal,
  type WorkspacePublication,
  type WorkspaceRun,
} from "../domain/workspace";
import { sourceAccess } from "./workspace-evidence";
import {
  automaticCapture,
  command,
  forEachBatch,
  observationId,
  recordId,
  type Actor,
} from "./workspace-resolver";

type Edit = {
  action: HistoryChange["action"];
  at: string;
  fields: string[];
  accountId?: string;
  name?: string;
};

const pageSize = 25;
/** Jira stamps the task and its change log separately. */
const sameChangeMs = 1000;
const creationMs = 5000;
/** Allow for a small clock difference between Forge and Jira. */
const clockSkewMs = 5000;

const fieldNames: Record<string, string> = {
  summary: "title",
  description: "description",
  priority: "priority",
  status: "status",
  assignee: "assignee",
};

type Person = { accountId?: string; displayName?: string };

/** Read who changed a Jira task, newest first, from Jira's own change log. */
async function jiraEdits(actor: Actor, id: string) {
  const response = await actor.client.requestJira(
    route`/rest/api/3/issue/${id}?fields=created,creator&expand=changelog`,
  );
  if (!response.ok) return () => undefined;
  const { fields, changelog } = await response.json();
  const histories: Array<{
    created: string;
    author?: Person;
    items?: Array<{ field: string }>;
  }> = changelog?.histories ?? [];
  return (version: string): Edit | undefined => {
    const savedAt = Date.parse(version);
    const near = (at: string, limit: number) =>
      Math.abs(Date.parse(at) - savedAt) <= limit;
    const matches = histories.filter(({ created }) => near(created, sameChangeMs));
    if (matches.length) {
      const [{ author, created }] = matches;
      return {
        action: "edited",
        at: created,
        accountId: author?.accountId,
        name: author?.displayName,
        fields: [
          ...new Set(
            matches
              .filter((match) => match.author?.accountId === author?.accountId)
              .flatMap(({ items }) => items ?? [])
              .map(({ field }) => fieldNames[field.toLowerCase()] ?? "details"),
          ),
        ],
      };
    }
    if (fields?.created && near(fields.created, creationMs))
      return {
        action: "created",
        at: fields.created,
        accountId: fields.creator?.accountId,
        name: fields.creator?.displayName,
        fields: [],
      };
  };
}

async function pageEdits(actor: Actor, id: string) {
  const response = await actor.client.requestConfluence(
    route`/wiki/api/v2/pages/${id}/versions?limit=50&sort=-modified-date`,
  );
  if (!response.ok) return () => undefined;
  const versions: Array<{ number: number; createdAt: string; authorId?: string }> =
    (await response.json()).results ?? [];
  return (version: string): Edit | undefined => {
    const match = versions.find(({ number }) => String(number) === version);
    return (
      match && {
        action: match.number === 1 ? "created" : "edited",
        at: match.createdAt,
        accountId: match.authorId,
        fields: [],
      }
    );
  };
}

/** Find the Kinlet approval that wrote this edit, if there is one. */
function approvalFor(
  publications: WorkspacePublication[],
  source: SourceRef,
  edit: Edit,
) {
  const at = Date.parse(edit.at);
  for (const publication of publications) {
    if (
      publication.approver !== edit.accountId ||
      at < Date.parse(publication.approvedAt) - clockSkewMs
    )
      continue;
    const step = publication.steps.find(
      ({ source: target, status, checkedAt, fields }) =>
        status === "applied" &&
        !!checkedAt &&
        sourceKey(target) === sourceKey(source) &&
        at <= Date.parse(checkedAt) + clockSkewMs &&
        (source.kind === "confluence" ||
          fields.some((field) =>
            edit.fields.includes(field === "body" ? "description" : field),
          )),
    );
    if (step) return { publication, step };
  }
}

/**
 * Say who made each saved change. Names come from Jira and Confluence when
 * History opens and are never stored. A source that can't answer is left out.
 */
export async function readHistoryChanges(
  actor: Actor,
  payload: Record<string, unknown>,
) {
  const ids = Array.isArray(payload.ids)
    ? [...new Set(payload.ids.slice(0, pageSize).map(recordId))]
    : [];
  const rows = (await actor.store.checkpointsById(ids)).map(({ data }) => data);
  const saves = rows.filter((data: Checkpoint) => automaticCapture(data));
  const changes: Record<string, HistoryChange> = {};
  const [observations, publications] = !saves.length ? [[], []] : await Promise.all([
    actor.store.observationsById(
      saves.map(({ id, sources }) => observationId(id, sources[0])),
    ),
    actor.store.recent<WorkspacePublication>("publication", undefined, 50),
  ]);
  const saved = new Map(observations.map(({ id, data }) => [id, data]));
  const read = sourceAccess(actor);
  const bySource = new Map<string, Checkpoint[]>();
  for (const save of saves) {
    const key = sourceKey(save.sources[0]);
    bySource.set(key, [...(bySource.get(key) ?? []), save]);
  }

  const names = new Map<string, Promise<string | undefined>>();
  function nameOf({ accountId, name }: Pick<Edit, "accountId" | "name">) {
    if (name || !accountId || accountId === actor.id) return name;
    if (!names.has(accountId))
      names.set(
        accountId,
        actor.client
          .requestJira(route`/rest/api/3/user?accountId=${accountId}`)
          .then((response) => (response.ok ? response.json() : undefined))
          .then((user) =>
            typeof user?.displayName === "string" ? user.displayName : undefined,
          )
          .catch(() => undefined),
      );
    return names.get(accountId)!;
  }
  const origins = new Map<string, Promise<HistoryChange["kinlet"]>>();
  function originOf(proposalId: string) {
    if (!origins.has(proposalId))
      origins.set(
        proposalId,
        (async () => {
          const proposal = await actor.store.get<WorkspaceProposal>(
            "proposal",
            proposalId,
          );
          const runId = proposal?.data.runId;
          if (!runId) return { fromAgent: false };
          const run = await actor.store.get<WorkspaceRun>("run", runId);
          return { fromAgent: true, agentName: run?.data.agentName };
        })(),
      );
    return origins.get(proposalId)!;
  }

  // Project states have no author worth showing: Kinlet assembles them.
  const copies = rows.filter(
    (data) => !automaticCapture(data) && !data.recordedAt && data.author,
  );
  await forEachBatch(copies, async ({ id, author, startedAt, finishedAt }) => {
    changes[id] = {
      action: "saved",
      at: finishedAt ?? startedAt,
      fields: [],
      you: author === actor.id,
      who: await nameOf({ accountId: author }),
    };
  });
  await forEachBatch([...bySource.values()], async (versions) => {
    const source = versions[0].sources[0];
    try {
      if (!(await read(source))) return;
      const find = await (source.kind === "jira" ? jiraEdits : pageEdits)(
        actor,
        source.id,
      );
      for (const { id } of versions) {
        const observation = saved.get(observationId(id, source));
        if (observation?.status !== "captured") continue;
        const edit = find(observation.version.version);
        if (!edit) continue;
        const approval = approvalFor(
          publications.map(({ data }) => data),
          source,
          edit,
        );
        changes[id] = {
          action: edit.action,
          at: edit.at,
          fields: approval
            ? approval.step.fields.map((field) =>
                field === "body" && source.kind === "jira" ? "description" : field,
              )
            : edit.fields,
          you: edit.accountId === actor.id,
          who: await nameOf(edit),
          ...(approval && {
            kinlet: await originOf(approval.publication.proposalId),
          }),
        };
      }
    } catch (error) {
      console.error("[Kinlet] Could not read who changed a source", error);
    }
  });
  return { changes };
}

command("workspace.historyChanges", readHistoryChanges);
