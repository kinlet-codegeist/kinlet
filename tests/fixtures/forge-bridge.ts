// Browser regression fixture for the Forge Custom UI. It is excluded from app builds.
import { defaultReviewTemplates } from "../../src/domain/workspace";
import type {
  DraftChange,
  PublicationStep,
  ReviewChoice,
  SourceRef,
} from "../../src/domain/workspace";

const params = new URLSearchParams(location.search);
const fixture = params.get("fixture");
const mcpAddress = "https://mcp.atlassian.com/forge/" + (
  params.get("env") === "production"
    ? "8b985948-8740-4b43-8bc1-ab1da77f5516"
    : "be0aae42-c487-4b41-8222-0aafe4a29339"
);
const isNewProject = fixture === "empty-project";
const isEmpty = fixture === "empty" || fixture === "member" || isNewProject;
// "unfinished-publish" adds an approval that was interrupted before it reached Jira.
const manyReviews = fixture === "overview-attention" || fixture === "unfinished-publish";
const at = "2026-11-26T20:16:52-06:00";
const project = { id: "10205", key: "NOVA" };
const task = { kind: "jira", id: "10411" } as const;
const policy = { kind: "confluence", id: "3866949" } as const;
const taskTitle = "Test payment failures";
const paid =
  "Orders must only be marked as paid after successful payment confirmation.";
const signIn = "Shoppers must sign in before checkout.";
const guest = "Shoppers may check out as guests.";
const retry = "Every payment retry must reuse the original order.";
const retryException =
  "Exception: retrying a payment during a dispute must create a new order.";
const noDuplicate = "Payment retries must never create duplicate charges.";
const body = "Verify checkout errors and recovery.";
const retryCheck =
  "A failed payment can be retried on the same order without a duplicate charge.";
const oldTitle = "Verify payment retries after shopper sign-in";
const newTitle = "Verify a guest can retry a failed payment";
const policyTitle = "Nova Commerce — Product Requirements";
const proposalName = "Nova checkout — eligibility and payment retry";
const milestone = {
  id: "recorded-nova",
  name: "Recorded project state",
  recordedAt: at,
  startedAt: at,
  finishedAt: at,
  sourceCount: 2,
};
const older = {
  ...milestone,
  id: "older-nova",
  recordedAt: "2026-11-24T13:25:00-06:00",
};
const automatic = {
  id: "auto",
  name: "Test payment failures (NOVA-6)",
  startedAt: at,
  finishedAt: at,
  sourceCount: 1,
  automatic: true,
  activitySource: { kind: "jira", title: taskTitle, taskKey: "NOVA-6" },
};
const automaticPage = {
  ...automatic,
  id: "auto-page",
  activitySource: { kind: "confluence", title: policyTitle },
};
const namedMilestone = {
  id: "launch-milestone",
  name: "Checkout sign-off",
  startedAt: "2026-11-25T18:00:00Z",
  finishedAt: "2026-11-25T18:00:00Z",
  sourceCount: 2,
};
// One row for each way a change can be explained in History.
const explained = [
  { id: "by-agent", key: "NOVA-6", title: taskTitle, minutes: 5, change: { action: "edited", fields: ["description"], you: true, kinlet: { fromAgent: true, agentName: "Codex" } } },
  { id: "by-person", key: "NOVA-6", title: taskTitle, minutes: 24, change: { action: "edited", fields: ["title", "priority"], you: false, who: "Ana Torres" } },
  { id: "page-edit", title: policyTitle, minutes: 41, change: { action: "edited", fields: [], you: false, who: "Ana Torres" } },
  { id: "no-name", key: "NOVA-8", title: "Check order emails", minutes: 55 },
  { id: "created", key: "NOVA-9", title: "Check gift cards", minutes: 90, change: { action: "created", fields: [], you: false, who: "Ana Torres" } },
  { id: "old-agent", key: "NOVA-9", title: "Check gift cards", minutes: 70, change: { action: "edited", fields: ["title"], you: false, who: "Ana Torres", kinlet: { fromAgent: true } } },
  { id: "first-save", key: "NOVA-3", title: "Check refunds", minutes: 120, change: { action: "edited", fields: ["status"], you: false, who: "Ana Torres", at: "2026-11-03T16:00:00Z" } },
].map(({ minutes, change, key, title, id }) => {
  const savedAt = new Date(Date.parse(at) - minutes * 60_000).toISOString();
  return {
    change: change && { at: savedAt, ...change },
    entry: { ...automatic, id, name: title, startedAt: savedAt, finishedAt: savedAt,
      activitySource: { kind: key ? "jira" : "confluence", title, taskKey: key } },
  };
});
const savedMilestones: Array<typeof namedMilestone> = [];
const delivery = { source: { kind: "confluence", id: "3866950" }, label: "Delivery and returns policy" };
const payments = { source: { kind: "confluence", id: "3866951" }, label: "Payment rules for every country where Nova Commerce sells" };
const changedRules = [
  { source: policy, label: policyTitle, before: signIn, after: guest, held: 1, proposalIds: ["proposal"] },
  { ...delivery, before: "Orders over $50 ship for free.", after: "Orders over $75 ship for free.", held: 2, proposalIds: ["unreviewed", "proposal"] },
  {
    source: { kind: "jira", id: "10412" }, taskKey: "NOVA-7", label: "Check guest checkout",
    before: "Guests must confirm their email before paying.", removed: true, held: 1, proposalIds: ["proposal"],
  },
  {
    ...payments, held: 1, proposalIds: ["proposal"],
    before: "If a card payment fails, retry it three times, wait ten minutes between attempts, and email the shopper after the last one.",
    after: "If a card payment fails, retry it once, then ask the shopper to choose another way to pay and keep their cart for seven days.",
  },
  { ...delivery, before: "Returns are free for 30 days.", after: "Returns are free for 14 days.", held: 1, proposalIds: ["proposal"] },
  { ...payments, before: "Show prices without tax.", held: 1, proposalIds: ["proposal"] },
];
const branch = {
  id: "nova-branch",
  name: "Nova checkout review",
  checkpointId: milestone.id,
  createdAt: at,
  revision: 1,
};
const repairCheckpoint = {
  ...milestone,
  id: "repair-start",
  name: "Revise held title",
};
const repairBranch = {
  ...branch,
  id: "repair",
  name: "Revise held title",
  checkpointId: repairCheckpoint.id,
  repair: { source: task, field: "title", proposalId: "proposal" },
};
const run = {
  id: "nova-run", branchId: branch.id, createdAt: at,
  objective: "Review Nova checkout against the saved payment requirements.",
};
const doneRun = { ...run, id: "done-run", branchId: repairBranch.id, objective: "Update the checkout title" };
let preparedRun: typeof run | undefined;
const sources = [
  { source: task, label: taskTitle + " (NOVA-6)", status: "captured" },
  {
    source: policy,
    label: policyTitle + " (" + policy.id + ")",
    status: "captured",
  },
];
let retentionDays: number | null = null;
let expiredSessions = fixture === "expired-sessions";
let tracking = !isEmpty || isNewProject;
let synced = tracking && fixture !== "syncing";
// In a new project, the second check finds the task someone just created.
let foundTask = !isNewProject;
let checks = 0;
let revision = 1;
let repairDraft: DraftChange = { source: task, title: oldTitle };
let repairProposalName = "Nova checkout title repair";
let chosen: string[] = [];
let approvedProposal = "proposal";
let stepStatus: PublicationStep["status"] =
  fixture === "verified"
    ? "applied"
    : fixture === "verify"
      ? "verification_required"
      : "pending";

let secondStepStatus: PublicationStep["status"] = "pending";
const calls: Array<{ action: string; payload: Record<string, unknown> }> = [];
let reviewsUnavailable = fixture === "overview-error";
Object.assign(window, {
  kinletFixtureCalls: calls,
  kinletRestoreReviews: () => { reviewsUnavailable = false; },
});

const cite = {
  required: true,
  source: policy,
  label: policyTitle,
  savedVersion: "6",
  version: "7",
};
const title: ReviewChoice = {
  id: "title",
  source: task,
  label: taskTitle,
  taskKey: "NOVA-6",
  field: "title",
  base: taskTitle,
  current: taskTitle,
  proposed: oldTitle,
  conflict: false,
  available: false,
  hold: "evidence_changed",
  evidence: "title-evidence",
  citations: [{ ...cite, status: "changed", quote: signIn, currentQuote: guest }],
};
const wording: ReviewChoice = {
  id: "body",
  source: task,
  label: taskTitle,
  taskKey: "NOVA-6",
  field: "body",
  base: body,
  current: body,
  proposed: body + "\n\n" + retryCheck,
  conflict: false,
  available: true,
  evidence: "body-evidence",
  citations: [{ ...cite, status: "current", quote: retry }],
};
// A second, unrelated suggestion, so two reviews never open the same edits.
const trackingName = "Order tracking proposal";
const trackingTask = {
  source: { kind: "jira", id: "10419" }, taskKey: "NOVA-9", label: "Show order tracking",
} as const;
const deliveryCite = { ...cite, ...delivery, source: { kind: "confluence", id: "3866950" }, savedVersion: "3", version: "4" } as const;
const trackingBody = "Show where the order is after it ships.";
const trackingEdits: ReviewChoice[] = [
  {
    ...title, ...trackingTask, id: "tracking-title", base: trackingTask.label, current: trackingTask.label,
    proposed: "Show order tracking and free delivery over $50", evidence: "tracking-title-evidence",
    citations: [{
      ...deliveryCite, status: "changed",
      quote: "Orders over $50 ship for free.", currentQuote: "Orders over $75 ship for free.",
    }],
  },
  {
    ...wording, ...trackingTask, id: "tracking-body", base: trackingBody, current: trackingBody,
    proposed: trackingBody + "\n\nEmail the shopper a tracking link when the order ships.",
    evidence: "tracking-body-evidence",
    citations: [{ ...deliveryCite, savedVersion: "4", status: "current", quote: "Every order gets a tracking link by email." }],
  },
];
const repaired: ReviewChoice = {
  ...title,
  hold: undefined,
  proposed: repairDraft.title ?? newTitle,
  available: true,
  citations: [{ ...cite, savedVersion: "7", status: "current", quote: guest }],
};
function doc(...texts: string[]) {
  return {
    type: "doc",
    version: 1,
    content: texts.map((text) => ({
      type: "paragraph",
      content: [{ type: "text", text }],
    })),
  };
}
function observation(source: SourceRef, current: boolean) {
  return {
    status: "captured",
    version: {
      source,
      title: source.kind === "jira" ? taskTitle : policyTitle,
      key: source.kind === "jira" ? "NOVA-6" : policy.id,
      version: current ? "7" : "6",
      body:
        source.kind === "jira"
          ? doc(body)
          : doc(
              paid,
              current ? guest : signIn,
              retry,
              noDuplicate,
              ...(current && (fixture === "retained-quote" || fixture === "past-approval") ? [retryException] : []),
            ),
    },
  };
}
export const router = {
  async open(path: string) {
    calls.push({ action: "native.open", payload: { path } });
  },
};

export const view = {
  getContext: async () => ({
    cloudId: "fixture",
    accountId: "fixture",
    environmentId: "development",
    siteUrl: "https://one-atlas-bgwc.atlassian.net",
    extension: {
      project,
      ...(fixture === "review-handoff" && {
        type: "jira:projectPage",
        location: "https://one-atlas-bgwc.atlassian.net/jira/software/projects/NOVA/apps/kinlet?kinletView=reviews",
      }),
      ...(fixture?.startsWith("task-review") && {
        type: "jira:issueAction",
        issue: { id: task.id },
      }),
    },
  }),
  theme: {
    enable: async () => {
      const theme = new URLSearchParams(location.search).get("theme");
      document.documentElement.dataset.colorMode = theme ?? (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
    },
  },
};
export async function requestJira(path: string) {
  if (fixture === "guided-offline") calls.push({ action: "native.jira", payload: { path } });
  if (fixture === "agents" && path.startsWith("/rest/api/3/search/jql")) {
    return Response.json({ isLast: true, issues: [{ key: "NOVA-42", fields: { summary: "Confirm refund timing" } }] });
  }
  if (fixture === "classic-navigation") {
    const issue = {
      id: task.id,
      key: "NOVA-6",
      fields: {
        summary: taskTitle,
        project,
        updated: at,
        description: doc(body),
        attachment: [],
      },
    };
    if (path.startsWith("/rest/api/3/search/jql"))
      return Response.json({ isLast: true, issues: [issue] });
    if (path.startsWith("/rest/api/3/issue/NOVA-6?"))
      return Response.json(issue);
  }
  return Response.json({ isLast: true, issues: [] });
}
export async function requestConfluence(path: string) {
  if (fixture === "guided-offline") calls.push({ action: "native.confluence", payload: { path } });
  return Response.json({}, { status: 404 });
}
export async function requestTeamworkGraph() {
  return Response.json({});
}

export async function invoke(
  key: string,
  payload: Record<string, unknown> = {},
) {
  const action = key.replace(/^workspace\./, "");
  calls.push({ action, payload });
  const openReceipt = fixture === "unfinished-publish" || stepStatus === "applied"
    ? [{ id: "receipt", proposalId: approvedProposal, approvedAt: at, steps: [stepStatus] }]
    : [];
  switch (action) {
    case "taskReviewContext":
      return {
        task: { key: "NOVA-6", title: taskTitle, version: at },
        pages: fixture === "task-review-jira" ? [] : [{ id: policy.id, title: policyTitle, version: "7" }],
        suggestionsIncomplete: false,
      };
    case "prepareTaskReview":
      return { id: run.id };
    case "recheckDecisions":
      return {
        hits: [{
          publicationId: "receipt", baseId: milestone.id, step: 0,
          task, taskKey: "NOVA-6", title: taskTitle, field: "body",
          approvedAt: at, approver: "you", evidence: [{ ...cite, status: "current", quote: retry }],
        }],
        next: null,
      };
    case "followUpRecheck":
      return { id: branch.id };
    case "load":
      return {
        canManage: fixture !== "member",
        mcpAddress,
        scope: isEmpty ? null : { revision: 1, sources: [task, policy] },
        checkpoints: isEmpty ? [] : [milestone, older, ...(payload.includeBranchVersions ? [repairCheckpoint] : [])],
        ...(payload.includeAgentTasks && {
          agents: fixture === "agents" || manyReviews ? [
            { name: "Codex", lastUsedAt: new Date(Date.now() - 2 * 3600_000).toISOString() },
            { name: "Claude Code", lastUsedAt: new Date(Date.now() - 26 * 3600_000).toISOString() },
          ] : [],
        }),
        ...(payload.includeAgentTasks && synced && foundTask && { latestAutomaticVersion: automatic }),
        branches: isEmpty ? [] : [branch, repairBranch],
        runs: isEmpty ? [] : [
          ...preparedRun ? [preparedRun] : [],
          run,
          ...fixture === "agents" ? [doneRun] : [],
          ...fixture === "many-agents" ? Array.from({ length: 6 }, (_, i) => ({
            ...run, id: "extra-" + i, objective: "Task " + i + " " + "long task ".repeat(20),
            createdAt: new Date(Date.parse(at) + (i + 1) * 60000).toISOString(),
          })) : [],
        ],
        proposals: isEmpty
          ? []
          : [
              {
                id: "proposal",
                name: proposalName,
                branchId: branch.id,
                runId: run.id,
                createdAt: at,
              },
              ...(fixture === "agents" ? [{
                id: "done-proposal", name: "Checkout title fix", branchId: repairBranch.id,
                runId: doneRun.id, createdAt: at, done: true,
              }] : []),
              ...(manyReviews ? [
                { id: "unreviewed", name: trackingName, branchId: branch.id, createdAt: at },
                { id: "closed", name: "Completed catalog proposal", branchId: branch.id, createdAt: at },
              ] : []),
            ],
        publications:
          fixture === "verified" || manyReviews ||
          (fixture === "guided-offline" && stepStatus === "applied")
            ? [
                ...openReceipt,
                ...(manyReviews ? [{
                  id: "closed-receipt", proposalId: "closed", approvedAt: at, steps: ["applied"],
                }] : []),
              ]
            : [],
      };
    case "attention":
      if (reviewsUnavailable) throw new Error("Could not check reviews");
      return {
        edits: {
          ...isEmpty || (fixture === "guided-offline" && stepStatus !== "applied") ? { published: 0, waiting: 0, held: 0 }
            : manyReviews
            ? { published: stepStatus === "applied" ? 7 : 6, waiting: stepStatus === "applied" ? 1 : 2, held: 7 }
            : { published: stepStatus === "applied" ? 1 : 0, waiting: stepStatus === "applied" ? 0 : 1, held: 1 },
          leftOut: 0,
          recentOnly: false,
        },
        changedRules: isEmpty ? [] : manyReviews ? changedRules : changedRules.slice(0, 1),
        proposals: isEmpty
          ? []
          : [
              { id: "proposal", name: proposalName, createdAt: at, held: 1, ready: 1, fromAgent: true },
              ...(fixture === "many-reviews" ? Array.from({ length: 12 }, (_, i) => ({
                id: "review-" + i, name: "Review item " + i,
                createdAt: new Date(Date.parse(at) + i * 60000).toISOString(),
                ...(i === 3 ? { conflicts: 1 } : { ready: 1 }),
              })) : []),
              ...(manyReviews
                ? [
                    {
                      id: "unreviewed",
                      name: trackingName,
                      createdAt: at,
                      held: 1,
                      ...(!(stepStatus === "applied" && approvedProposal === "unreviewed") && { ready: 1 }),
                    },
                    {
                      id: "closed",
                      name: "Completed catalog proposal",
                      createdAt: at,
                    },
                  ]
                : []),
            ],
        publications:
          manyReviews
            ? [
                ...openReceipt,
                {
                  id: "closed-receipt",
                  proposalId: "closed",
                  approvedAt: at,
                  steps: ["applied"],
                },
              ]
            : [],
      };
    case "trackingStatus":
      if (!tracking) return { enabled: false };
      if (
        fixture === "storage-limit" &&
        calls.some(({ action }) => action === "retryTracking")
      )
        return {
          enabled: true,
          phase: "issues",
          syncFailure: {
            message:
              "Automatic history reached its storage safety limit. Tracking cannot save new versions until workspace storage is reduced.",
          },
        };
      if (fixture === "error")
        return {
          enabled: true,
          syncFailure: { reference: "KINLET-ABCDEF01" },
          phase: "pages",
        };
      if (!synced && fixture !== "syncing" && ++checks >= 2) synced = true;
      return synced
        ? {
            enabled: true,
            lastSuccessfulSync: fixture === "fresh-agents" ? new Date(Date.now() - 60000).toISOString() : at,
            lastSyncCounts: isNewProject
              ? { issues: Number(foundTask), pages: 0, additional: 0 }
              : { issues: 5, pages: 3, additional: 0 },
          }
        : { enabled: true, phase: "issues" };
    case "enableTracking":
      tracking = true;
      return { enabled: true };
    case "retryTracking":
      if (calls.filter((call) => call.action === "retryTracking").length === 1) {
        if (fixture === "unexpected-error")
          throw new TypeError("SQL status 500: private resolver details");
        if (fixture === "reported-error")
          return { kinletFailure: { reference: "KINLET-A1B2C3D4" } };
      }
      synced = true;
      if (calls.filter((call) => call.action === "retryTracking").length > 1) foundTask = true;
      return { attempted: true };
    case "disableTracking":
      tracking = false;
      return { enabled: false };
    case "checkpointHistory":
      return {
        ...(fixture === "unreadable-history" && { hidden: 1 }),
        checkpoints: [...savedMilestones, ...fixture === "who-changed" || fixture === "names-unavailable"
          ? [{ ...milestone, recordedAt: new Date(at).toISOString() }, ...explained.map(({ entry }) => entry), older, namedMilestone]
          : manyReviews
          ? [milestone, automatic, older, ...[1, 2, 3].map((n) => ({
              ...older,
              id: "milestone-" + n,
              name: "Checkout snapshot " + n,
              recordedAt: undefined,
              startedAt: "2026-11-0" + n + "T10:00:00Z",
              finishedAt: "2026-11-0" + n + "T10:00:00Z",
            }))]
          : tracking && foundTask ? [milestone, automatic, older, namedMilestone] : []],
        next: null,
      };
    case "historyChanges":
      if (fixture === "names-unavailable") throw new Error("Jira is unavailable");
      return {
        changes: Object.fromEntries([
          { entry: automatic, change: { ...explained[0].change, at } },
          ...savedMilestones.map((entry) => ({
            entry, change: { action: "saved", at: entry.finishedAt, fields: [], you: true },
          })),
          { entry: namedMilestone, change: { action: "saved", at: namedMilestone.finishedAt, fields: [], you: true } },
          ...[1, 2, 3].map((n) => ({
            entry: { id: "milestone-" + n },
            change: { action: "saved", at: "2026-11-0" + n + "T10:00:00Z", fields: [], you: false, who: "Ana Torres" },
          })),
          ...explained,
        ].flatMap(({ entry, change }) =>
          change && (payload.ids as string[]).includes(entry.id) ? [[entry.id, change]] : [])),
      };
    case "checkpointSummary": {
      const version = [milestone, automatic, automaticPage, older, namedMilestone, ...savedMilestones]
        .find(({ id }) => id === payload.checkpointId) ?? milestone;
      if (!payload.includeAgentSources) return version;
      const listed = version === automatic ? [task] : version === automaticPage ? [policy] : [task, policy];
      const readableSources = listed.map((source) => {
        const { key, title } = observation(source, false).version;
        return { source, key, title };
      });
      if (fixture === "long-agent-version") {
        for (let i = 1; i <= 4; i++) {
          readableSources.push({ source: { kind: "jira", id: "1050" + i }, key: "NOVA-" + (40 + i), title: "Extra task " + i });
        }
      }
      return { ...version, sourceCount: readableSources.length, readableSources };
    }
    case "openProjectState":
      return milestone;
    case "createBranch":
      return { id: "prepared-draft", revision: 0 };
    case "searchApprovals":
      return {
        hits: [{
          publicationId: "receipt",
          title: "Checkout retry approval",
          reason: "Keep the payment retry check.",
        }, {
          publicationId: "closed-receipt",
          title: "Completed catalog proposal",
          reason: "Product signed off the new price rule.",
        }].filter(({ reason }) => reason.toLowerCase().includes(String(payload.query).toLowerCase())),
      };
    case "coverage":
      return {
        sources: payload.checkpointId === automatic.id ? [sources[0]]
          : payload.checkpointId === automaticPage.id ? [sources[1]] : sources,
        unavailable: 0,
      };
    case "compare": {
      if (fixture === "comparison-failed") throw new Error("Comparison unavailable");
      const source = payload.source as SourceRef;
      return {
        saved: observation(source, payload.baseId === repairCheckpoint.id),
        current: observation(source, true),
      };
    }
    case "compareProjectStates":
      return {
        sources: [
          { source: task, status: "same", label: "NOVA-6" },
          { source: policy, status: "changed", label: policyTitle },
        ],
        unavailable: 0,
      };
    case "templates":
      return defaultReviewTemplates;
    case "retention":
      return { days: retentionDays, hasExpired: retentionDays !== null && expiredSessions };
    case "saveRetention":
      retentionDays = typeof payload.days === "number" ? payload.days : null;
      return { days: retentionDays, hasExpired: retentionDays !== null && expiredSessions };
    case "removeExpiredSessions":
      expiredSessions = false;
      return { count: 1 };
    case "crossProjectImpact":
      return [{ key: "OPS-4", title: "Check payment alerts", relation: "relates to" }];
    case "milestoneSources":
      return {
        sources: isEmpty ? [] : [
          { source: task, label: "NOVA-6 · " + taskTitle },
          { source: policy, label: policyTitle },
        ],
        unavailable: 0,
        revision: isEmpty ? 0 : 1,
      };
    case "saveScope":
      return { revision: Number(payload.revision) + 1 };
    case "capture":
      savedMilestones.unshift({
        ...namedMilestone, id: "saved-milestone-" + (savedMilestones.length + 1), name: String(payload.name),
        startedAt: new Date().toISOString(), finishedAt: new Date().toISOString(),
      });
      return savedMilestones[0];
    case "discover":
      return {
        issues: [
          { id: task.id, key: "NOVA-6", title: taskTitle },
          { id: "10412", key: "NOVA-7", title: "Check guest checkout" },
        ],
        pages: [{ id: policy.id, title: policyTitle }],
        pageError: "",
      };
    case "branchDecision":
      return null;
    case "branch":
      return {
        branch:
          payload.branchId === "repair"
            ? { ...repairBranch, revision }
            : branch,
        base: payload.branchId === "repair" ? repairCheckpoint : milestone,
        ...(payload.branchId === "repair" && {
          repairEvidence: {
            source: policy,
            earlierQuotes: [{ quote: signIn, version: "6" }],
            suggestedQuote: guest,
          },
        }),
        changes:
          payload.branchId === "repair"
            ? [repairDraft]
            : [
                {
                  source: task,
                  title: oldTitle,
                  body: body + "\n\n" + retryCheck,
                },
              ],
        revisions: [{ revision, createdAt: at }],
      };
    case "saveDraft":
      if (payload.branchId === "repair") {
        const change = payload.change as DraftChange;
        if (
          change.source.id !== task.id ||
          change.body !== undefined ||
          change.priorityId !== undefined
        )
          throw new Error("Only the title can be repaired.");
        repairDraft = change;
      }
      return { revision: ++revision };
    case "revision":
      return {
        revision: payload.revision,
        changes: payload.branchId === "repair" ? [repairDraft] : [],
      };
    case "openRun":
      if (fixture === "agents") {
        preparedRun = { ...run, id: "prepared-run", branchId: String(payload.branchId), objective: String(payload.objective) };
        return { id: preparedRun.id };
      }
      return { id: run.id };
    case "run":
      return {
        run: {
          ...run,
          revision: 1,
          objective:
            "Review Nova checkout against the saved payment requirements.",
        },
        own: true,
        visible: true,
        questions: [],
      };
    case "setupCheckoutDemo":
      return { id: "practice" };
    case "checkoutDemoStatus":
      return { proposalId: "proposal", ticketKey: "NOVA-6", policyChanged: true, retryApplied: stepStatus === "applied" };
    case "previewProposal":
      if (payload.proposalId === "unreviewed")
        return {
          createdAt: at, name: trackingName, unavailable: 0, checkpointId: milestone.id,
          choices: trackingEdits.filter(({ id }) =>
            !(stepStatus === "applied" && approvedProposal === "unreviewed" && chosen.includes(id))),
        };
      return {
        createdAt: at,
        branchName: branch.name,
        agentProposal: true,
        agentName: "Codex",
        name:
          payload.proposalId === "repair-proposal"
            ? repairProposalName
            : proposalName,
        choices:
          payload.proposalId === "repair-proposal"
            ? [repaired]
            : [
                ...(fixture === "repair-verified" ? [] : [fixture === "task-requirement" ? {
                  ...title,
                  citations: [{
                    ...title.citations![0], source: { kind: "jira", id: "10412" } as const, taskKey: "NOVA-7",
                    label: "Checkout policy", savedVersion: "2026-12-07T17:13:00Z", version: "2026-12-08T17:10:00Z",
                  }],
                } : title]),
                ...(fixture === "two-quotes" ? [{
                  ...wording, id: "other-body", source: { kind: "jira", id: "10412" },
                  taskKey: "NOVA-7", citations: [{ ...cite, status: "current", quote: noDuplicate }],
                }] : []),
                ...(fixture === "shared-evidence" ? [
                  { ...title, id: "priority-hold", field: "priority" },
                  { ...title, id: "catalog-title", source: { kind: "jira", id: "10412" }, taskKey: "NOVA-7", label: "Check catalog access" },
                ] : []),
                ...(fixture === "multiple-publication-steps" || fixture === "interrupted-publication" ? [{
                  ...wording, id: "policy-title", source: policy, taskKey: undefined,
                  label: policyTitle, field: "title", proposed: "Guest checkout requirements",
                }] : []),
                fixture === "target-conflict"
                  ? { ...wording, conflict: true }
                  : fixture === "no-quote"
                    ? { ...wording, citations: undefined }
                  : fixture === "unchanged-evidence"
                    ? {
                        ...wording,
                        citations: wording.citations!.map((citation) => ({ ...citation, savedVersion: "7" })),
                      }
                  : fixture === "empty-description"
                    ? {
                        ...wording,
                        base: "",
                        current: "",
                        proposed: retryCheck,
                      }
                    : wording,
              ],
        unavailable: 0,
        checkpointId: milestone.id,
        ...(fixture === "repair-verified" && {
          repairs: [
            {
              field: "title",
              label: newTitle,
              source: task,
              publicationId: "repair-receipt",
              verifiedAt: at,
            },
          ],
        }),
      };
    case "approve":
      chosen = (payload.selection as Array<{ id: string }>).map(({ id }) => id);
      if (chosen.includes("title") && payload.proposalId !== "repair-proposal")
        throw new Error("Evidence changed.");
      approvedProposal = String(payload.proposalId);
      return { id: "receipt" };
    case "publishNext": {
      const multiple = fixture === "multiple-publication-steps" || fixture === "interrupted-publication";
      if (fixture === "interrupted-publication" && stepStatus === "pending") {
        stepStatus = "verification_required";
        return { done: false, status: stepStatus };
      }
      if (stepStatus !== "applied") stepStatus = "applied";
      else if (multiple) secondStepStatus = "applied";
      return {
        done: !multiple || secondStepStatus === "applied",
        status: "applied",
      };
    }
    case "publication":
      if (payload.publicationId === "repair-receipt")
        return {
          id: "repair-receipt",
          proposalName: "Fix: title for NOVA-6",
          proposalId: "repair-proposal",
          reason: "The guest checkout rule was verified.",
          approvedAt: at,
          canContinue: true,
          steps: [
            {
              index: 0,
              label: newTitle,
              status: "applied",
              source: task,
              taskKey: "NOVA-6",
              field: "title",
              verifiedChanges: [{ field: "title", value: newTitle }],
            },
          ],
        };
      if (approvedProposal === "unreviewed") {
        const [, edit] = trackingEdits;
        return {
          id: "receipt", proposalId: "unreviewed", proposalName: trackingName, heldAtApproval: 1, otherEdits: 1,
          reason: "Shoppers keep asking where their order is.", approvedAt: at, canContinue: true,
          steps: [{
            index: 0, label: edit.label, status: stepStatus, source: edit.source, taskKey: edit.taskKey, field: "body",
            ...(stepStatus === "applied"
              ? { verifiedChanges: [{ field: "body", value: edit.proposed }] }
              : { approvedChanges: [{ field: "body", current: edit.current, value: edit.proposed }] }),
          }],
        };
      }
      return {
        id: "receipt",
        proposalName,
        reason: "The retry rule still applies.",
        approvedAt: at,
        canContinue: true,
        proposalId: "proposal",
        ...((chosen.includes("body") || fixture === "unfinished-publish") && { heldAtApproval: 1, otherEdits: 1 }),
        ...(fixture === "left-out-edit" && { otherEdits: 1 }),
        steps: [
          {
            index: 0,
            label: taskTitle,
            status: stepStatus,
            source: task,
            taskKey: "NOVA-6",
            field: chosen.includes("title") ? "title" : "body",
            ...(stepStatus === "applied" && {
              verifiedChanges: chosen.includes("title")
                ? [{ field: "title", value: newTitle }]
                : [{ field: "body", value: body + "\n\n" + retryCheck }],
            }),
            ...(stepStatus === "pending" && {
              approvedChanges: chosen.includes("title")
                ? [{ field: "title", current: taskTitle, value: newTitle }]
                : [{ field: "body", current: body, value: body + "\n\n" + retryCheck }],
            }),
          },
          ...(fixture === "multiple-publication-steps" || fixture === "interrupted-publication"
            ? [
                {
                  index: 1,
                  label: policyTitle,
                  status: secondStepStatus,
                  source: policy,
                  field: "title",
                  ...(secondStepStatus === "applied" && {
                    verifiedChanges: [{ field: "title", value: "Guest checkout requirements" }],
                  }),
                  ...(secondStepStatus === "pending" && {
                    approvedChanges: [{ field: "title", current: policyTitle, value: "Guest checkout requirements" }],
                  }),
                },
              ]
            : []),
        ],
      };
    case "repair":
      return { id: repairBranch.id };
    case "submitProposal":
      if (
        fixture === "repair-submit-interrupted" &&
        calls.filter(({ action }) => action === "submitProposal").length === 1
      )
        return { kinletFailure: { reference: "KINLET-A1B2C3D4" } };
      repairProposalName = String(payload.name);
      return { id: "repair-proposal" };
    case "timeline":
      return {
        ...(fixture === "fix-activity" && {
          repairDrafts: [{
            branchId: repairBranch.id,
            name: repairBranch.name,
            revisions: [{ revision, createdAt: at }],
          }],
        }),
        entries: [
          {
            at,
            title: "Approved",
            detail: "The retry rule still applies.",
          },
        ],
      };
    default:
      throw new Error("Missing Forge regression fixture: " + action);
  }
}
