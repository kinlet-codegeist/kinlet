import { UserFacingError } from "./workspace-errors";
import type { AdfNode } from "../platform/atlassian-text";

export const workspaceLimits = {
  issues: 20,
  pages: 5,
  sourceBytes: 128 * 1024,
  draftBytes: 128 * 1024,
};
export type SourceRef = { kind: "jira" | "confluence"; id: string };
export type SourceVersion = {
  source: SourceRef;
  key: string;
  title: string;
  body: AdfNode | null;
  version: string;
  status?: string;
  priority?: { id: string; name: string };
  related?: Array<{ id: string; key: string; type: string }>;
};
export type MilestoneSource = { source: SourceRef; label: string };
export type DiscoveredSources = {
  issues: Array<{ id: string; key: string; title: string }>;
  pages: Array<{ id: string; title: string }>;
  pageError: string;
  issuesTruncated: boolean;
  pagesTruncated: boolean;
  relationshipsIncomplete: boolean;
};
export type Scope = { sources: SourceRef[]; revision: number };
export type Checkpoint = {
  id: string;
  name: string;
  startedAt: string;
  finishedAt?: string;
  author: string;
  sources: SourceRef[];
  recordedAt?: string;
  sourceCheckpoints?: Record<string, string>;
  limited?: boolean;
};
export type CheckpointSummary = Omit<
  Checkpoint,
  "sources" | "sourceCheckpoints"
> & {
  sourceCount: number;
  automatic?: boolean;
  activitySource?: {
    kind: SourceRef["kind"];
    title?: string;
    taskKey?: string;
  };
};

/** Who made a saved change, read from Jira or Confluence on request. */
export type HistoryChange = {
  /** "saved" is a milestone or another copy someone made in Kinlet. */
  action: "created" | "edited" | "saved";
  at: string;
  fields: string[];
  you: boolean;
  who?: string;
  /** Present when the edit was approved and published in Kinlet. */
  kinlet?: { fromAgent: boolean; agentName?: string };
};

export type AgentTaskVersion = CheckpointSummary & {
  readableSources: Array<Pick<SourceVersion, "source" | "key" | "title">>;
};

export type ProjectStateComparison = {
  sources: Array<{
    source: SourceRef;
    label: string;
    status: "changed" | "same" | "only_before" | "only_after" | "unavailable";
  }>;
  unavailable: number;
};
export type Coverage = {
  sources: Array<{
    source: SourceRef;
    label: string;
    status: Observation["status"];
  }>;
  unavailable: number;
};
export type Observation =
  | { status: "captured"; version: SourceVersion }
  | { status: "unavailable" | "too_large" | "pending" };

export type DraftChange = {
  source: SourceRef;
  title?: string;
  body?: string;
  priorityId?: string;
  citations?: Partial<Record<ReviewField, Citation[]>>;
  disputed?: ReviewField[];
};
export const reviewFields = ["title", "body", "priority"] as const;
export type ReviewField = (typeof reviewFields)[number];
export type Citation = {
  source: SourceRef;
  quote: string;
  required: boolean;
  version?: string;
};
export type CitationReview = {
  status: "current" | "changed" | "ambiguous" | "unavailable";
  required: boolean;
  source?: SourceRef;
  label?: string;
  taskKey?: string;
  quote?: string;
  currentQuote?: string;
  /** The wording was deleted and nothing was added in its place. */
  removed?: boolean;
  savedVersion?: string;
  version?: string;
};
export type ReviewTemplate = {
  id: string;
  revision: number;
  name: string;
  instructions: string;
  evidenceFor: ReviewField[];
  approval: "editors" | "admins";
};
export const defaultReviewTemplates: ReviewTemplate[] = [
  {
    id: "requirement",
    revision: 0,
    name: "Requirement change",
    instructions:
      "Cite the current requirement and the acceptance checks it affects.",
    evidenceFor: ["body"],
    approval: "editors",
  },
  {
    id: "bug",
    revision: 0,
    name: "Bug fix",
    instructions: "Cite the reported behavior and the expected result.",
    evidenceFor: ["body"],
    approval: "editors",
  },
  {
    id: "runbook",
    revision: 0,
    name: "Documentation update",
    instructions:
      "Cite the existing runbook passage and the decision that changes it.",
    evidenceFor: ["body"],
    approval: "editors",
  },
];
export type DecisionOrigin = { project: string; publicationId: string };
export type BitbucketEvidence = {
  url: string;
  commit: string;
  observedAt: string;
  statuses: Array<{
    key: string;
    state: "SUCCESSFUL" | "FAILED" | "INPROGRESS" | "STOPPED";
  }>;
};
export type RepairScope = {
  proposalId: string;
  source: SourceRef;
  field: ReviewField;
};

export type RepairEvidence = {
  source: SourceRef;
  earlierQuotes: Array<Pick<Citation, "quote" | "version">>;
  suggestedQuote?: string;
};

export type Branch = {
  id: string;
  name: string;
  checkpointId: string;
  createdAt: string;
  revision: number;
  predecessorId?: string;
  reversalOf?: string;
  requiredEdits?: string[];
  repair?: RepairScope;
  origin?: DecisionOrigin;
  reviewTemplate?: ReviewTemplate;
};
export type BranchRevision = {
  revision: number;
  createdAt: string;
  author: string;
  changes: DraftChange[];
};

export const sourceKey = ({ kind, id }: SourceRef) => kind + ":" + id;
export const validNativeId = (id: unknown): id is string =>
  typeof id === "string" && /^[1-9]\d{0,19}$/.test(id);
export const validRecordId = (id: unknown): id is string =>
  typeof id === "string" &&
  /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(id);

export function requireSource(value: unknown): SourceRef {
  if (!value || typeof value !== "object")
    throw new UserFacingError("Choose a Jira ticket or Confluence page.");
  const { id, kind } = value as Partial<SourceRef>;
  if ((kind !== "jira" && kind !== "confluence") || !validNativeId(id))
    throw new UserFacingError("Choose a Jira ticket or Confluence page.");
  return { kind, id };
}

export function requireName(value: unknown) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > 100)
    throw new UserFacingError("Enter a name of up to 100 characters.");
  return value.trim();
}

export type WorkspaceProposal = {
  id: string;
  name: string;
  branchId: string;
  checkpointId: string;
  revision: number;
  createdAt: string;
  runId?: string;
  changes: DraftChange[];
  template?: ReviewTemplate;
  predecessorId?: string;
  reversalOf?: string;
};
export type ReviewChoice = {
  id: string;
  source: SourceRef;
  label: string;
  taskKey?: string;
  field: ReviewField;
  base: string;
  current: string;
  proposed: string;
  conflict: boolean;
  available: boolean;
  evidence: string;
  citations?: CitationReview[];
  hold?:
    | "evidence_changed"
    | "evidence_unavailable"
    | "disputed"
    | "evidence_required";
};
export type PublishedEvidenceCheck = {
  checkedAt: string;
  checkpointId?: string;
  evidence: CitationReview[];
};

export type DecisionRecheck = {
  publicationId: string;
  baseId?: string;
  step: number;
  task: SourceRef;
  taskKey: string;
  title: string;
  field: ReviewField;
  approvedAt: string;
  approver?: string;
  evidence: CitationReview[];
};

export type DecisionRecheckPage = {
  hits: DecisionRecheck[];
  sourceVersion?: string;
  next: { at: string; id: string } | null;
  sourceUnavailable?: boolean;
};

export type TaskReviewContext = {
  task: { key: string; title: string; version: string };
  pages: Array<{ id: string; title: string; version: string }>;
  suggestionsIncomplete: boolean;
};

export type VerifiedRepair = {
  source: SourceRef;
  field: ReviewField;
  label: string;
  publicationId: string;
  verifiedAt: string;
};

/** Where each suggested edit stands, counted once per task or page field. */
export type EditSummary = {
  published: number;
  waiting: number;
  held: number;
  /** Not approved when the rest of its suggestion was. */
  leftOut: number;
  /** True when older suggestions aren't counted. */
  recentOnly: boolean;
};
/** A requirement that changed after a suggested edit quoted it, putting the edit on hold. */
export type ChangedRule = {
  source: SourceRef;
  label: string;
  taskKey?: string;
  before: string;
  after?: string;
  removed?: boolean;
  held: number;
  /** The suggestions these edits belong to, newest first. */
  proposalIds: string[];
};

export type PublicationStep = {
  source: SourceRef;
  fields: ReviewField[];
  desired: DraftChange;
  before: string;
  after: string;
  status:
    | "pending"
    | "applied"
    | "already_present"
    | "verification_required"
    | "source_changed";
  version?: string;
  citations?: Citation[];
  approvalVersions?: Record<string, string>;
  previous?: string;
  checkedAt?: string;
};
export type WorkspacePublication = {
  id: string;
  proposalId: string;
  approver: string;
  approvedAt: string;
  reason: string;
  steps: PublicationStep[];
  fieldApproval?: boolean;
  approvalKey?: string;
  heldAtApproval?: number;
};

export type WorkspaceRun = {
  id: string;
  branchId: string;
  checkpointId: string;
  revision: number;
  author: string;
  objective: string;
  instructions: string;
  createdAt: string;
  sources?: SourceRef[];
  template?: ReviewTemplate;
  bitbucket?: BitbucketEvidence;
  /** The name the agent gave when it picked up this request. */
  agentName?: string;
};
export const sessionFormat = "kinlet.codex-session.v1";
export const contextFormat = "kinlet.project-context.v1";
export const sessionEventTypes = [
  "user_message",
  "agent_message",
  "turn_started",
  "turn_completed",
  "tool_completed",
  "files_changed",
  "turn_failed",
] as const;
export type SessionEvent = {
  kind: (typeof sessionEventTypes)[number];
  at: string;
  text?: string;
};
export type SessionExport = {
  format: typeof sessionFormat;
  runId: string;
  threadId: string;
  events: SessionEvent[];
};

export type WorkspaceQuestion = {
  id: string;
  runId: string;
  createdAt: string;
  question: string;
  answer?: string;
};
