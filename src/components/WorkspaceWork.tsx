import { CopyReference, ErrorNotice, projectError, type UiError } from "./ErrorNotice";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Button, PageTitle } from "./ui";
import { Check, Copy, Ellipsis, LockKeyhole, Wrench } from "lucide-react";
import { Link } from "react-router-dom";
import {
  Feedback,
  Status,
  nativeRecordUrl,
  NativeRecordLink,
  RequirementChange,
  fieldLabel,
  countLabel,
  projectDate,
  sourceLabel,
} from "./ProjectUI";
import { plainText } from "../platform/atlassian-text";
import { sourceKey } from "../domain/workspace";
import type {
  CitationReview,
  Observation,
  PublicationStep,
  PublishedEvidenceCheck,
  SourceRef,
  ReviewChoice,
  VerifiedRepair,
  SessionExport,
  WorkspaceQuestion,
  WorkspaceRun,
} from "../domain/workspace";
import { runtime } from "../platform/runtime";
import { workspaceRequest } from "../platform/workspace";
import { useWorkspaceAccess } from "../platform/workspace-context";
import { downloadJson } from "../platform/download";
import { compareWording, normalizeQuote } from "../domain/plan-diff";
import { FieldDifference } from "./CheckpointComparison";
import { CitationList, WorkspaceTimeline } from "./WorkspaceEvidence";

type Preview = {
  name: string;
  branchName?: string;
  createdAt?: string;
  agentProposal?: boolean;
  agentName?: string;
  choices: ReviewChoice[];
  repairs?: VerifiedRepair[];
  unavailable: number;
  checkpointId?: string;
};
type Receipt = {
  id: string;
  proposalId: string;
  proposalName?: string;
  reason: string;
  approvedAt: string;
  heldAtApproval?: number;
  /** Edits in the proposal that this approval didn't include. */
  otherEdits?: number;
  canContinue: boolean;
  fieldApproval?: boolean;
  steps: Array<{
    index: number;
    label: string;
    status: PublicationStep["status"];
    field?: ReviewChoice["field"];
    fields?: ReviewChoice["field"][];
    fieldCount?: number;
    source?: SourceRef;
    taskKey?: string;
    hasEvidence?: boolean;
    verifiedChanges?: Array<{ field: ReviewChoice["field"]; value: string }>;
    approvedChanges?: Array<{ field: ReviewChoice["field"]; current: string; value: string }>;
  }>;
};
type RunDetail = {
  run: Partial<WorkspaceRun>;
  session?: SessionExport;
  own: boolean;
  visible?: boolean;
  questions?: WorkspaceQuestion[];
  canRemove?: boolean;
};
const stepLabels = {
  pending: "Not published yet",
  applied: "Published",
  already_present: "Published",
  verification_required: "Check Jira",
  source_changed: "Needs review",
};

function reviewState(choice: ReviewChoice) {
  // A target conflict still allows an explicit approval when Forge permits it.
  // It is never presented as ready or counted twice.
  if (choice.hold) return "held";
  if (!choice.available) return "blocked";
  return choice.conflict ? "conflict" : "ready";
}

const reviewStateLabel = {
  ready: "Ready for review",
  held: "On hold",
  blocked: "Needs a manual edit",
};
function citationVersion(version: string) {
  return /^\d+$/.test(version) ? "v" + version : projectDate(version);
}

/** "in v7" for a page, "on Dec 8, 2026" for a task. */
function atVersion(version: string) {
  return (/^\d+$/.test(version) ? "in " : "on ") + citationVersion(version);
}

function holdExplanation(choice: ReviewChoice) {
  switch (choice.hold) {
    case "evidence_changed": {
      const required = choice.citations?.filter(({ required }) => required) ?? [];
      if (required.some(({ status }) => status === "ambiguous"))
        return "The quote appears more than once in the requirement.";
      const changed = required.find(({ currentQuote }) => currentQuote);
      return changed?.version
        ? "The requirement it quotes changed " + atVersion(changed.version) + "."
        : "The wording this edit relies on no longer matches.";
    }
    case "evidence_unavailable":
      return "A requirement is unavailable. Ask the task or page owner for access, then check for changes.";
    case "disputed":
      return "The supporting requirements conflict. Send the edit back for a new proposal.";
    case "evidence_required":
      return "Add the requirement this edit relies on before approving it.";
  }
}

function choiceHeading(choice: ReviewChoice) {
  return (choice.taskKey ?? choice.label) + " · " +
    fieldLabel(choice.field, choice.source.kind);
}

export function MoreActions({ label, children }: { label: string; children: ReactNode }) {
  return (
    <details className="kx-review-more">
      <summary aria-label={label} title={label}>
        <Ellipsis size={18} aria-hidden="true" />
      </summary>
      <div>{children}</div>
    </details>
  );
}

export function changePassages(before: string, after: string) {
  const left = before.split("\n");
  const right = after.split("\n");
  let start = 0;
  while (
    start < left.length &&
    start < right.length &&
    left[start] === right[start]
  )
    start++;
  let end = 0;
  while (
    end < left.length - start &&
    end < right.length - start &&
    left[left.length - end - 1] === right[right.length - end - 1]
  )
    end++;
  return {
    before: left
      .slice(start, left.length - end)
      .join("\n")
      .trim(),
    after: right
      .slice(start, right.length - end)
      .join("\n")
      .trim(),
  };
}

function FocusedDiff({ choice, approved = false }: {
  choice: Pick<ReviewChoice, "source" | "field" | "base" | "current" | "proposed" | "conflict" | "hold">;
  approved?: boolean;
}) {
  if (choice.hold === "evidence_unavailable") return null;
  const delta = changePassages(choice.current, choice.proposed);
  const addition = !delta.before && !!delta.after;
  const removal = !!delta.before && !delta.after;
  const field = fieldLabel(choice.field, choice.source.kind).toLowerCase();
  const isExcerpt =
    delta.before !== choice.current || delta.after !== choice.proposed;
  const clip = (value: string) =>
    value.length > 1000 ? value.slice(0, 1000) + "…" : value;
  return (
    <>
      <div className="kx-diff">
        {delta.before && (
          <div className="kx-diff-before">
            <h4>{choice.source.kind === "jira" ? "Now in Jira" : "Now in Confluence"}</h4>
            <p>{clip(delta.before)}</p>
          </div>
        )}
        {(delta.after || removal) && (
          <div className="kx-diff-after">
            <h4>{addition ? "Will be added" : approved ? "Approved" : "Proposed"}</h4>
            <p>{removal ? "Remove this text" : clip(delta.after)}</p>
          </div>
        )}
      </div>
      {addition && (
        <p className="kx-meta">
          {choice.current.trim()
            ? `The rest of the ${field} doesn't change.`
            : `This ${field} is currently empty.`}
        </p>
      )}
      {!delta.before && !delta.after && (
        <p className="kx-meta">Show the full text to compare spacing.</p>
      )}
      {(addition ||
        removal ||
        isExcerpt ||
        choice.conflict ||
        delta.before.length > 1000 ||
        delta.after.length > 1000) && (
        <details className="kx-disclosure">
          <summary>{"Show full " + field}</summary>
          <div className="proposal-passages">
            {choice.base !== choice.current && (
              <section>
                <h4>Saved version</h4>
                <p className="plan-wording">{choice.base || "Empty"}</p>
              </section>
            )}
            <section>
              <h4>{choice.source.kind === "jira" ? "Now in Jira" : "Now in Confluence"}</h4>
              <p className="plan-wording">{choice.current || "Empty"}</p>
            </section>
            <section>
              <h4>{approved ? "After publishing" : "After approval"}</h4>
              <p className="plan-wording">{choice.proposed || "Empty"}</p>
            </section>
          </div>
        </details>
      )}
    </>
  );
}

type EvidenceComparison = { saved: Observation; current: Observation };

function comparisonText(observation: Observation) {
  if (observation.status !== "captured") return "";
  return [observation.version.title, plainText(observation.version.body)]
    .filter(Boolean).join("\n\n");
}

const changeKey = (before: string, after: string) =>
  JSON.stringify([normalizeQuote(before), normalizeQuote(after)]);

export function SupportingRequirement({
  cite,
  checkpointId,
  readComparison,
  label = cite.required ? "Requirement" : "Also quotes",
  shownChanges,
}: {
  cite: CitationReview;
  label?: string;
  /** Changes the reviewer can already see elsewhere on the page. */
  shownChanges?: Set<string>;
  checkpointId?: string;
  readComparison?: (source: SourceRef) => Promise<EvidenceComparison>;
}) {
  const { request, example } = useWorkspaceAccess();
  const [comparison, setComparison] = useState<EvidenceComparison>();
  const [full, setFull] = useState(false);
  const [error, setError] = useState<UiError | string>("");
  const [busy, setBusy] = useState(false);
  const url = !example && cite.source && nativeRecordUrl(cite.source, cite.taskKey);
  const version = cite.version && citationVersion(cite.version);
  // Pages have version numbers. Tasks only have the time they changed.
  const versionName = version && (version.startsWith("v") ? version : "the version from " + version);
  const current = cite.status === "current";
  const pageChanged = current && cite.savedVersion != null &&
    cite.version != null && cite.savedVersion !== cite.version;
  const showCheck = current && !pageChanged;
  const stateText = {
    current: "Quote still matches" + (versionName ? " " + versionName : ""),
    changed: cite.currentQuote ? ""
      : cite.removed
        ? "This requirement was removed" + (cite.version ? " " + atVersion(cite.version) : "") + "."
        : "The original quote is missing" + (versionName ? " in " + versionName : "") + ".",
    ambiguous: "The quoted wording appears more than once.",
    unavailable: "This requirement is unavailable. Ask the task or page owner for access.",
  }[cite.status];

  const source = cite.source;
  const record = source?.kind === "jira" ? "task" : "page";
  const loadComparison = useCallback((source: SourceRef) =>
    readComparison?.(source) ??
      request<EvidenceComparison>("compare", { baseId: checkpointId, source }),
  [checkpointId, readComparison, request]);

  useEffect(() => {
    setFull(false);
    setError("");
    setComparison(undefined);
    setBusy(false);
    if (!pageChanged || !source || !checkpointId) return;
    let active = true;
    setBusy(true);
    loadComparison(source).then(
      (value) => { if (active) setComparison(value); },
      () => { /* Keep the fallback and allow a manual retry. */ },
    ).finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, [checkpointId, source, pageChanged, loadComparison]);

  async function showFullComparison() {
    if (!source || !checkpointId) return;
    if (!comparison) {
      setBusy(true);
      setError("");
      try {
        setComparison(await loadComparison(source));
      } catch (reason) {
        setError(projectError(reason, "compare the supporting requirement"));
        return;
      } finally {
        setBusy(false);
      }
    }
    setFull(true);
  }

  const changes = useMemo(() => {
    if (!pageChanged || comparison?.saved.status !== "captured" ||
        comparison.current.status !== "captured") return [];
    return compareWording(comparisonText(comparison.saved), comparisonText(comparison.current)).groups;
  }, [comparison, pageChanged]);
  // Open by default when the page has a change the reviewer hasn't seen yet.
  const unseen = changes.some(({ before, after }) =>
    !shownChanges?.has(changeKey(before.join(" "), after.join(" "))));

  return (
    <div className="kx-evidence">
      {cite.label && (
        <p className="kx-evidence-source">
          <strong>{label}</strong>{" "}
          {url ? (
            <NativeRecordLink className="text-link" href={url}>
              {cite.label}
            </NativeRecordLink>
          ) : (
            cite.label
          )}
        </p>
      )}
      {cite.quote && (cite.status === "changed" ? (
        <RequirementChange before={cite.quote} after={cite.currentQuote}
          beforeNote={cite.savedVersion && citationVersion(cite.savedVersion)} afterNote={version} />
      ) : <blockquote>{cite.quote}</blockquote>)}
      {stateText && (
        <p className={"kx-evidence-status" + (showCheck ? " kx-evidence-current" : "")}>
          {showCheck && <Check size={15} aria-hidden="true" />}
          {stateText}
        </p>
      )}
      {pageChanged && !full && (
        <div className="kx-version-changes" aria-live="polite">
          {changes.length ? (
            <details className="kx-disclosure" open={unseen}>
              <summary>{countLabel(changes.length, "other change")} {cite.source?.kind === "jira" ? "in this task" : "on this page"}</summary>
              {changes.map(({ before, after }, index) => (
                <RequirementChange key={index} before={before.join(" ")} after={after.join(" ")} />
              ))}
            </details>
          ) : (
            <p>{busy ? `Comparing ${record} versions…` : `The ${record} changed. Compare versions before you approve.`}</p>
          )}
        </div>
      )}
      {source && checkpointId && (!full || !comparison) && (
        <button type="button" className="text-link kx-compare-source" disabled={busy} onClick={() => void showFullComparison()}>
          {busy ? "Comparing…" : `Compare ${record} versions`}
        </button>
      )}
      {error && <Feedback kind="error"><ErrorNotice error={error} /></Feedback>}
      {full && comparison && (
        comparison.current.status !== "captured" ? (
          <Feedback>The current version is unavailable or too large to display.</Feedback>
        ) : comparison.saved.status === "captured" ? (
          <FieldDifference
            label="What changed"
            versionsLabel="Show both"
            before={comparisonText(comparison.saved)}
            after={comparisonText(comparison.current)}
            earlierLabel={"Earlier version · " + citationVersion(comparison.saved.version.version)}
            laterLabel={"Current version · " + citationVersion(comparison.current.version.version)}
          />
        ) : (
          <details className="kx-disclosure" open>
            <summary>Current wording</summary>
            <Feedback>The earlier version is unavailable.</Feedback>
            <p className="plan-wording">
              {plainText(comparison.current.version.body) || comparison.current.version.title}
            </p>
          </details>
        )
      )}
    </div>
  );
}

function sharedCitationKey(cite: CitationReview) {
  if (!cite.source || !cite.quote || cite.status === "unavailable") return;
  return JSON.stringify([
    sourceKey(cite.source), cite.quote, cite.savedVersion, cite.version, cite.status,
  ]);
}

async function publishApprovedEdits(
  request: ReturnType<typeof useWorkspaceAccess>["request"],
  publicationId: string,
  limit: number,
) {
  for (let step = 0; step < limit; step++) {
    const result = await request<{
      done: boolean;
      status?: PublicationStep["status"];
    }>("publishNext", { publicationId });
    if (result.done) return true;
    if (result.status !== "applied" && result.status !== "already_present")
      return false;
  }
  return false;
}

export function WorkspaceProposalReview({
  id,
  onPublishInterrupted,
  onPublished,
  onBranch,
  practice = false,
  standalone = false,
  readOnly = false,
  initialReason = "",
}: {
  id: string;
  practice?: boolean;
  standalone?: boolean;
  readOnly?: boolean;
  initialReason?: string;
  onPublishInterrupted: (id: string) => Promise<void>;
  onPublished?: () => void;
  onBranch: (id: string, action?: "agent") => Promise<void>;
}) {
  const { request, example } = useWorkspaceAccess();
  const [preview, setPreview] = useState<Preview>();
  const [selected, setSelected] = useState<string[]>([]);
  const [follow, setFollow] = useState<string[]>([]);
  const followRequest = useRef<{ key: string; id: string } | null>(null);
  const [reason, setReason] = useState(initialReason);
  const [published, setPublished] = useState<string>();
  const [error, setError] = useState<UiError | string>("");
  const [approvalError, setApprovalError] = useState<UiError>();
  const [busy, setBusy] = useState(true);
  const attempt = useRef<{ key: string; requestId: string } | null>(null);
  const evidenceId = useId();
  const comparisons = useRef(new Map<string, Promise<EvidenceComparison>>());
  const readComparison = useCallback((source: SourceRef) => {
    const key = JSON.stringify([preview?.checkpointId, sourceKey(source)]);
    const cached = comparisons.current.get(key);
    if (cached) return cached;
    const comparison = request<EvidenceComparison>("compare", {
      baseId: preview?.checkpointId,
      source,
    }).catch((error) => {
      if (comparisons.current.get(key) === comparison) comparisons.current.delete(key);
      throw error;
    });
    comparisons.current.set(key, comparison);
    return comparison;
  }, [preview, request]);
  async function load() {
    setBusy(true);
    setError("");
    setApprovalError(undefined);
    setSelected([]);
    setFollow([]);
    comparisons.current.clear();
    try {
      setPreview(
        await request<Preview>("previewProposal", { proposalId: id }),
      );
    } catch (err) {
      setPreview(undefined);
      setError(projectError(err, "open this proposal"));
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    void load();
  }, [id]);
  const approved =
    preview?.choices.filter((item) => item.available && selected.includes(item.id)) ?? [];
  const approvable = preview?.choices.filter(({ available }) => available).length ?? 0;
  const shownChanges = new Set(
    preview?.choices.flatMap(({ citations = [] }) => citations).flatMap(({ quote, currentQuote }) =>
      quote && currentQuote ? [changeKey(quote, currentQuote)] : []),
  );
  const summary = preview?.choices.reduce(
    (counts, choice) => {
      counts[reviewState(choice)]++;
      return counts;
    },
    { ready: 0, held: 0, conflict: 0, blocked: 0 },
  );
  const citations = new Map<string, {
    cite: CitationReview;
    fields: Map<string, { label: string; required: boolean }>;
  }>();
  if (!practice) {
    for (const choice of preview?.choices ?? []) {
      for (const cite of choice.citations ?? []) {
        const key = sharedCitationKey(cite);
        if (!key) continue;
        const group = citations.get(key) ?? { cite, fields: new Map() };
        group.fields.set(choice.id, {
          label: choiceHeading(choice),
          required: cite.required || group.fields.get(choice.id)?.required === true,
        });
        citations.set(key, group);
      }
    }
  }
  const groups = [...citations].filter(([, { fields }]) => fields.size > 1);
  const evidenceLinks = new Map(
    groups.map(([key], index) => [
      key,
      { id: evidenceId + "-evidence-" + (index + 1), number: index + 1 },
    ]),
  );
  async function startRepair(fieldId: string) {
    setBusy(true);
    setError("");
    try {
      const branch = await request<{ id: string }>("repair", { proposalId: id, fieldId });
      await onBranch(branch.id);
    } catch (err) {
      setError(projectError(err, "start this fix"));
    } finally {
      setBusy(false);
    }
  }

  async function approve(event: FormEvent) {
    event.preventDefault();
    if (readOnly || busy || !approved.length || !reason.trim()) return;
    const selection = approved.map(({ id, evidence }) => ({ id, evidence }));
    const key = JSON.stringify([id, reason.trim(), selection]);
    if (attempt.current?.key !== key)
      attempt.current = { key, requestId: crypto.randomUUID() };
    setBusy(true);
    setError("");
    setApprovalError(undefined);
    try {
      const result = await request<{ id: string }>("approve", {
        proposalId: id,
        requestId: attempt.current.requestId,
        reason,
        selection,
      });
      let complete = false;
      try {
        complete = await publishApprovedEdits(request, result.id, approved.length);
      } catch {
        // A write can succeed before its response is lost. The receipt checks
        // the recorded state before offering any further writes.
      }
      if (complete) {
        setPublished(result.id);
        onPublished?.();
      } else {
        await onPublishInterrupted(result.id);
      }
    } catch (err) {
      setApprovalError(projectError(err, "approve the selected edits"));
    } finally {
      setBusy(false);
    }
  }
  if (published) {
    return <WorkspaceReceipt
      id={published}
      practice={practice}
      onBranch={onBranch}
      onReview={() => {
        setPublished(undefined);
        void load();
      }}
    />;
  }
  const Heading = standalone ? "h1" : "h2";
  return (
    <section className="card padded-card workspace-card kx-review">
      <header className="kx-review-header">
        <div>
          <Heading>{preview?.name ?? "Review proposal"}</Heading>
          {!practice && preview?.createdAt && (
            <p className="kx-meta">
              <span>Suggested by {preview.agentProposal ? preview.agentName ?? "an agent" : "a person"}</span>
              <span aria-hidden="true">·</span>
              <time dateTime={preview.createdAt}>{projectDate(preview.createdAt)}</time>
            </p>
          )}
        </div>
        <div className="kx-review-tools">
          {practice ? (
            <Button disabled={busy} onClick={() => void load()}>Check for updates</Button>
          ) : !example && (
            <MoreActions label="More proposal actions">
              <Button variant="ghost" disabled={busy} onClick={() => void load()}>Check for changes</Button>
              <CopyReference reference={id} />
            </MoreActions>
          )}
        </div>
      </header>
      {busy && <Feedback kind="loading">Checking the latest changes…</Feedback>}
      {error && (
        <p role="alert" className="live-error">
          <ErrorNotice error={error} />
        </p>
      )}
      {summary && !practice && !!preview?.choices.length && (
        <div className="kx-review-summary" aria-label="Edit status">
          {!!summary.ready && (
            <Status tone="success">{summary.ready} ready for review</Status>
          )}
          {!!summary.held && (
            <Status tone="warning">{summary.held} on hold</Status>
          )}
          {!!summary.conflict && (
            <Status tone="warning">
              {summary.conflict} changed in Jira
            </Status>
          )}
          {!!summary.blocked && (
            <Status tone="warning">{summary.blocked} need a manual edit</Status>
          )}
        </div>
      )}
      {preview && (
        <form
          className="workspace-form"
          onSubmit={(event) => void approve(event)}
        >
          {!!preview.unavailable && (
            <Feedback>
              {countLabel(
                preview.unavailable,
                "task or page is",
                "tasks or pages are",
              )}{" "}
              unavailable.
            </Feedback>
          )}
          {!!preview.repairs?.length && (
            <section aria-label="Published fixes">
              <h3>Published fixes</h3>
              <ul className="kx-list">
                {preview.repairs.map((repair) => {
                  const field = fieldLabel(repair.field, repair.source.kind);
                  return (
                    <li key={repair.publicationId}>
                      <div className="kx-row-body">
                        <strong>
                          {field} · {sourceLabel(repair.source, repair.label)}
                        </strong>
                        <p className="kx-meta">
                          Verified{" "}
                          <time dateTime={repair.verifiedAt}>
                            {projectDate(repair.verifiedAt)}
                          </time>
                        </p>
                      </div>
                      <Link
                        className="text-link"
                        to={
                          "/jira?view=workspace&record=publication&id=" +
                          encodeURIComponent(repair.publicationId)
                        }
                        aria-label={
                          "Open repair receipt for " + field + " on " + repair.label
                        }
                      >
                        Open repair receipt
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
          {!preview.choices.length && !preview.repairs?.length && (
            <p>No changes to review in the tasks and pages you can access.</p>
          )}
          {groups.length > 0 && (
            <section aria-label="Shared requirements">
              <h3>Shared requirements</h3>
              {groups.map(([key, { cite, fields }], index) => (
                <section key={key} id={evidenceLinks.get(key)?.id} tabIndex={-1} className="kx-evidence-group">
                  <h4>Requirement {index + 1}</h4>
                  <SupportingRequirement
                    cite={{ ...cite, required: [...fields.values()].some(({ required }) => required) }}
                    label="From"
                    shownChanges={shownChanges}
                    checkpointId={preview.checkpointId}
                    readComparison={readComparison}
                  />
                  <ul className="kx-list" aria-label="Edits quoting this requirement">
                    {[...fields].map(([id, { label, required }]) => (
                      <li key={id}>{label} · {required ? "Required" : "Supporting"}</li>
                    ))}
                  </ul>
                </section>
              ))}
            </section>
          )}
          {preview.choices.map((choice) => {
            const state = reviewState(choice);
            const field = fieldLabel(choice.field, choice.source.kind);
            return (
              <article
                className={
                  "workspace-choice kx-review-field" +
                  (state !== "ready"
                    ? " kx-review-attention"
                    : " kx-review-ready")
                }
                key={choice.id}
              >
                <div className="kx-field-heading">
                  <h3>{practice ? field : choiceHeading(choice)}</h3>
                  {!practice && (
                    <div className="kx-review-tools">
                      <Status tone={state === "ready" ? "success" : "warning"}>
                        {state === "held" && <LockKeyhole size={12} aria-hidden="true" />}
                        {state === "conflict"
                          ? "Changed in " + (choice.source.kind === "jira" ? "Jira" : "Confluence")
                          : reviewStateLabel[state]}
                      </Status>
                      {!example && !readOnly && choice.hold !== "evidence_unavailable" &&
                        (choice.hold || choice.conflict || (choice.citations?.length ?? 0) >= 2) && (
                        <MoreActions label={"More actions for " + choiceHeading(choice)}>
                          <label className="workspace-checkbox">
                            <input
                              type="checkbox"
                              checked={follow.includes(choice.id)}
                              disabled={busy}
                              onChange={(event) => {
                                const checked = event.target.checked;
                                setFollow((items) =>
                                  checked
                                    ? [...items, choice.id]
                                    : items.filter((item) => item !== choice.id),
                                );
                              }}
                            />
                            Send back for a new proposal
                          </label>
                          {!choice.hold && (choice.citations?.length ?? 0) >= 2 && (
                            <button
                              className="text-link"
                              type="button"
                              disabled={busy}
                              onClick={async (event) => {
                                event.currentTarget.closest("details")?.querySelector("summary")?.focus();
                                setBusy(true);
                                setError("");
                                try {
                                  await request("disputeEvidence", {
                                    proposalId: id,
                                    field: choice.id,
                                  });
                                  await load();
                                } catch (err) {
                                  setError(projectError(err, "mark the requirements as conflicting"));
                                  setBusy(false);
                                }
                              }}
                            >
                              Mark requirements as conflicting
                            </button>
                          )}
                        </MoreActions>
                      )}
                    </div>
                  )}
                </div>
                {choice.hold && (
                  <p className="kx-review-note">{holdExplanation(choice)}</p>
                )}
                {choice.conflict && (
                  <p className="kx-review-note">
                    Someone edited this {field.toLowerCase()} after the proposal. Compare before approving.
                  </p>
                )}
                {practice ? (
                  <div className="proposal-passages">
                    {choice.conflict && (
                      <section>
                        <h4>Saved version</h4>
                        <p className="plan-wording">{choice.base || "Empty"}</p>
                      </section>
                    )}
                    <section>
                      <h4>Current Jira text</h4>
                      <p className="plan-wording">
                        {choice.current || "Empty"}
                      </p>
                    </section>
                    <section>
                      <h4>Proposed change</h4>
                      <p className="plan-wording">
                        {choice.hold === "evidence_unavailable"
                          ? "Unavailable"
                          : choice.proposed || "Empty"}
                      </p>
                    </section>
                  </div>
                ) : (
                  <FocusedDiff choice={choice} />
                )}
                {!practice && !choice.hold && !choice.citations?.length && (
                  <p className="kx-review-note kx-no-quote">
                    No requirement quoted. Check this edit yourself.
                  </p>
                )}
                {!practice && !!choice.citations?.length && (
                  <div
                    className="kx-evidence-group"
                    aria-label="Supporting requirements"
                  >
                    {choice.citations.map((cite, index) => {
                      const groupKey = sharedCitationKey(cite);
                      const target = groupKey && evidenceLinks.get(groupKey);
                      if (target)
                        return (
                          <Button
                            key={index}
                            size="small"
                            onClick={() => document.getElementById(target.id)?.focus()}
                          >
                            {(cite.required ? "Required" : "Supporting") + " · Read requirement " + target.number}
                          </Button>
                        );
                      return (
                        <SupportingRequirement
                          key={JSON.stringify([index, cite.source, cite.quote, cite.status, cite.savedVersion, cite.version])}
                          cite={cite}
                          shownChanges={shownChanges}
                          checkpointId={preview.checkpointId}
                          readComparison={readComparison}
                        />
                      );
                    })}
                  </div>
                )}
                {practice && !!choice.citations?.length && (
                  <details className="checkout-practice-options">
                    <summary>See the rule behind this change</summary>
                    <CitationList citations={choice.citations} />
                  </details>
                )}
                {!readOnly && choice.available && (
                  <label className="workspace-checkbox kx-check">
                    <input
                      type="checkbox"
                      disabled={busy || !choice.available}
                      checked={selected.includes(choice.id)}
                      onChange={(event) => {
                        const checked = event.target.checked;
                        setSelected((previous) =>
                          checked
                            ? [...previous, choice.id]
                            : previous.filter((value) => value !== choice.id),
                        );
                      }}
                    />
                    {practice
                      ? "Keep " + field.toLowerCase() + " change"
                      : choice.conflict
                        ? "Approve anyway"
                        : "Approve " + field.toLowerCase()}
                  </label>
                )}
                {!practice && !readOnly && choice.hold === "evidence_changed" && (
                  <Button className="kx-fix" disabled={busy} onClick={() => void startRepair(choice.id)}>
                    <Wrench size={15} aria-hidden="true" /> Fix {field.toLowerCase()}
                  </Button>
                )}
                {practice && !readOnly && choice.hold === "evidence_changed" && (
                  <Button variant="ghost" disabled={busy} onClick={() => void startRepair(choice.id)}>
                    Write a replacement
                  </Button>
                )}
              </article>
            );
          })}
          {!readOnly && approvable > 0 && (
            <>
              {approvalError && <Feedback kind="error"><ErrorNotice error={approvalError} /></Feedback>}
              <div className={practice ? "kx-approval" : "kx-approval-dock kx-review-footer"}>
              <label>
                {practice
                  ? "Why does this change make sense?"
                  : <span className="kx-visually-hidden">Why are you approving this?</span>}
                <textarea
                  value={reason}
                  rows={practice ? 2 : 1}
                  placeholder={practice ? undefined : "Why are you approving this?"}
                  maxLength={600}
                  required
                  disabled={busy}
                  onChange={(e) => setReason(e.target.value)}
                />
              </label>
              {!practice && (
                <p className="kx-approval-status" aria-live="polite">
                  {approved.length} of {countLabel(approvable, "edit")} selected.
                  {!!summary?.held && ` ${summary.held} on hold won't be published.`}
                </p>
              )}
              <div className="kx-review-footer-actions">
                <Button
                  type="submit"
                  variant="primary"
                  disabled={busy || !approved.length || !reason.trim()}
                  disabledReason={!practice && !busy
                    ? !approved.length ? "Select an edit to approve." : "Write a reason to approve."
                    : undefined}
                >
                  {busy ? "Approving and publishing…" : approved.length
                    ? "Approve and publish " + countLabel(approved.length, "edit")
                    : "Approve and publish edits"}
                </Button>
              </div>
              </div>
            </>
          )}
        </form>
      )}
      {follow.length > 0 && (
        <form
          className="workspace-form"
          onSubmit={async (event) => {
            event.preventDefault();
            setBusy(true);
            setError("");
            const key = JSON.stringify(follow);
            if (followRequest.current?.key !== key)
              followRequest.current = { key, id: crypto.randomUUID() };
            try {
              const branch = await request<{ id: string }>(
                "followUp",
                {
                  proposalId: id,
                  name: (preview?.name ?? "Follow-up proposal").slice(0, 100),
                  fields: follow,
                  requestId: followRequest.current.id,
                },
              );
              await onBranch(branch.id, "agent");
            } catch (err) {
              setError(projectError(err, "send these edits back"));
            } finally {
              setBusy(false);
            }
          }}
        >
          <Button type="submit" disabled={busy}>Send back for a new proposal</Button>
        </form>
      )}
      <WorkspaceTimeline
        proposalId={id}
        label={practice ? "See review history" : "Activity"}
      />
    </section>
  );
}

function PublishedEvidence({
  publicationId,
  step,
}: {
  publicationId: string;
  step: number;
}) {
  const { request } = useWorkspaceAccess();
  const [result, setResult] = useState<PublishedEvidenceCheck>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<UiError | string>("");

  async function check() {
    setBusy(true);
    setResult(undefined);
    setError("");
    try {
      setResult(
        await request<PublishedEvidenceCheck>(
          "checkPublishedEvidence",
          { publicationId, step },
        ),
      );
    } catch (reason) {
      setError(projectError(reason, "compare the published requirements"));
    } finally {
      setBusy(false);
    }
  }

  const needsReview = result?.evidence.some(
    ({ status }) => status !== "current",
  );
  return (
    <div className="kx-evidence-group">
      <Button size="small" disabled={busy} onClick={() => void check()}>
        {busy
          ? "Checking evidence…"
          : result
            ? "Check again"
            : "Check current requirements"}
      </Button>
      {error && <Feedback kind="error"><ErrorNotice error={error} /></Feedback>}
      {result && (
        <>
          <p role="status">
            {needsReview
              ? "Some cited wording needs review."
              : "All cited wording still matches."}{" "}
            <span className="kx-meta">
              Checked{" "}
              <time dateTime={result.checkedAt}>
                {projectDate(result.checkedAt)}
              </time>
            </span>
          </p>
          {result.evidence.map((cite, index) => (
            <SupportingRequirement
              key={result.checkedAt + ":" + index}
              cite={cite}
              checkpointId={result.checkpointId}
            />
          ))}
        </>
      )}
    </div>
  );
}

export function WorkspaceReceipt({
  id,
  onReview,
  onBranch,
  onApplied,
  practice = false,
}: {
  id: string;
  practice?: boolean;
  onApplied?: () => void | Promise<void>;
  onReview: (id: string) => void;
  onBranch: (id: string) => Promise<void>;
}) {
  const { request, example } = useWorkspaceAccess();
  const [receipt, setReceipt] = useState<Receipt>();
  const [error, setError] = useState<UiError | string>("");
  const [busy, setBusy] = useState(true);
  const [publishError, setPublishError] = useState<UiError>();
  const [reversalName, setReversalName] = useState("");
  const reversalRequest = useRef<{ name: string; id: string } | null>(null);
  async function load() {
    setReceipt(
      await request<Receipt>("publication", { publicationId: id }),
    );
  }
  async function perform(work: () => Promise<unknown>) {
    setBusy(true);
    setError("");
    setPublishError(undefined);
    try {
      await work();
    } catch (err) {
      setError(projectError(err, "complete this step"));
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    void perform(load);
  }, [id]);
  const next = receipt?.steps.find(
    (step) =>
      step.status !== "applied" &&
      step.status !== "already_present" &&
      (!receipt.fieldApproval || step.status !== "source_changed"),
  );
  const pending = receipt?.steps.filter(({ status }) => status === "pending") ?? [];
  const pendingCount = pending.reduce((count, step) => count + (step.fieldCount ?? 1), 0);
  const destination = pending.every(({ source }) => source?.kind === "jira")
    ? " to Jira"
    : pending.every(({ source }) => source?.kind === "confluence")
      ? " to Confluence"
      : "";
  const held = receipt?.steps.some((step) => step.status === "source_changed");
  const verified = !!receipt?.steps.length && !next && !held;
  const published = receipt?.steps.some((step) => step.status === "applied");
  const heldAtApproval = practice ? 0 : (receipt?.heldAtApproval ?? 0);
  const showReviewNearSummary = verified && heldAtApproval > 0;
  // An unfinished approval only needs the proposal for edits it didn't include.
  const finishing = !practice && !verified && !held;
  const otherEdits = receipt?.otherEdits ?? 0;
  const reviewAction = receipt && (!finishing || heldAtApproval + otherEdits > 0) && (
    <Button onClick={() => onReview(receipt.proposalId)}>
      {held
        ? "Review remaining changes"
        : practice
          ? "See your review"
          : finishing
            ? heldAtApproval
              ? "Review " + countLabel(heldAtApproval, "edit") + " on hold"
              : "See " + countLabel(otherEdits, "other edit")
          : heldAtApproval
            ? "Return to review"
            : "Open proposal"}
    </Button>
  );
  const verifiedLinks = new Map<
    string,
    { kind: SourceRef["kind"]; label: string }
  >();
  for (const kind of ["jira", "confluence"] as const) {
    for (const step of receipt?.steps ?? []) {
      if (
        example || step.source?.kind !== kind ||
        (step.status !== "applied" && step.status !== "already_present")
      )
        continue;
      const url = nativeRecordUrl(step.source, step.taskKey);
      if (url) verifiedLinks.set(url, { kind, label: step.label });
    }
  }
  async function publish() {
    if (busy || !next || next.status === "source_changed" || !receipt?.canContinue) return;
    setBusy(true);
    setPublishError(undefined);
    // A verification click checks only the interrupted step. Each write still
    // uses the existing permission, evidence and read-back checks.
    const limit = practice || next.status === "verification_required" ? 1 : pending.length;
    try {
      await publishApprovedEdits(request, id, limit);
      await load();
      await onApplied?.();
    } catch (err) {
      setPublishError(projectError(err, "finish publishing"));
      // The previous request may have written before its response was lost.
      // Re-read the receipt before making the next action available.
      try {
        await load();
      } catch {
        setReceipt(undefined);
      }
    } finally {
      setBusy(false);
    }
  }

  const publishAction = receipt?.canContinue && next &&
    next.status !== "source_changed" && (
      <Button disabled={busy} variant="primary" onClick={() => void publish()}>
        {next.status === "verification_required"
          ? "Check Jira and continue"
          : practice
            ? "Publish to Jira"
            : "Publish " + countLabel(pendingCount, "edit") + (example ? " in example" : destination)}
      </Button>
    );

  const canUndo = !practice && !example && verified && published;
  const undo = canUndo && (
              <details>
                <summary>Undo this change</summary>
                <p>
                  Creates a proposal that puts the old text back. It needs approval like any edit.
                </p>
                <form
                  className="workspace-form"
                  onSubmit={(event) => {
                    event.preventDefault();
                    const name = reversalName.trim();
                    if (reversalRequest.current?.name !== name)
                      reversalRequest.current = {
                        name,
                        id: crypto.randomUUID(),
                      };
                    const requestId = reversalRequest.current.id;
                    void perform(async () => {
                      const branch = await request<{ id: string }>(
                        "reversePublication",
                        { publicationId: id, name, requestId },
                      );
                      await onBranch(branch.id);
                    });
                  }}
                >
                  <label>
                    Name
                    <input
                      required
                      maxLength={100}
                      value={reversalName}
                      onChange={(event) => setReversalName(event.target.value)}
                    />
                  </label>
                  <Button type="submit" disabled={busy || !reversalName.trim()}>
                    Create undo proposal
                  </Button>
                </form>
              </details>
  );

  return (
    <>
      {!practice && !example && (
        <PageTitle
          title={receipt?.proposalName ? (verified ? "Result · " : held ? "Publish · " : "Finish publishing · ") + receipt.proposalName : "Publish"}
          actions={canUndo ? <MoreActions label="More publish actions">{undo}</MoreActions> : undefined}
        />
      )}
    <section className="card padded-card workspace-card kx-receipt">
      <div className="live-heading">
        <h2>
          {practice
            ? receipt && !next && !held
              ? "Change saved to Jira"
              : "Apply your approved change"
            : verified
              ? "Published"
              : held
                ? published
                  ? "Some edits were published"
                  : "Paused for review"
                : next?.status === "verification_required"
                  ? "Check what reached Jira"
                  : receipt
                    ? countLabel(pendingCount, "edit") + " approved, not published yet"
                    : "Publish"}
        </h2>
        {!verified && (
          <Button disabled={busy} onClick={() => void perform(load)}>Check status</Button>
        )}
      </div>
      {busy && <p role="status">Checking what reached Jira…</p>}
      {error && (
        <p role="alert" className="live-error">
          <ErrorNotice error={error} />
        </p>
      )}
      {publishError && (practice || !receipt) && (
        <Feedback kind="error"><ErrorNotice error={publishError} /></Feedback>
      )}
      {receipt && (
        <>
          {!practice && (
            <>
              <p className="kx-meta">
                Approved <time dateTime={receipt.approvedAt}>{projectDate(receipt.approvedAt)}</time>
              </p>
              {verified && receipt.steps.flatMap((step) => step.verifiedChanges?.map(({ field }) => (
                <p key={step.index + ":" + field} className="kx-publish-success">
                  {(step.taskKey ?? step.label) + " " + fieldLabel(field, step.source?.kind ?? "jira").toLowerCase() +
                    (step.status === "already_present" ? " already matches in " : " updated in ") +
                    (step.source?.kind === "confluence" ? "Confluence." : "Jira.")}
                </p>
              )) ?? [])}
              {next?.status === "verification_required" && (
                <Feedback>
                  Kinlet can't tell whether the last publish reached Jira. Check Jira, then continue.
                </Feedback>
              )}
              {!receipt.canContinue && !!next && (
                <Feedback>
                  The person who approved these edits can finish publishing them.
                </Feedback>
              )}
            </>
          )}
          {practice && !!verifiedLinks.size && (
            <div className="kx-actions" aria-label="Verified records">
              {[...verifiedLinks].map(([url, { kind }]) => (
                <NativeRecordLink
                  key={url}
                  href={url}
                  className="button button-primary button-normal"
                >
                  Open in {kind === "jira" ? "Jira" : "Confluence"}

                </NativeRecordLink>
              ))}
            </div>
          )}
          {heldAtApproval > 0 && (
            <Feedback>
              {countLabel(heldAtApproval, "edit was", "edits were")} on hold
              when you approved these edits.
            </Feedback>
          )}
          {showReviewNearSummary && (
            <div className="kx-actions">{reviewAction}</div>
          )}
          <p>
            {!practice && <strong>Approval reason </strong>}
            {receipt.reason}
          </p>
          <ol className="kx-list">
            {receipt.steps.map((step) => {
              const url =
                !example && step.source && nativeRecordUrl(step.source, step.taskKey);
              const applied =
                step.status === "applied" || step.status === "already_present";
              const fields = step.fields ?? (step.field ? [step.field] : []);
              const heading = [step.taskKey ?? step.label, ...fields.map((field) =>
                fieldLabel(field, step.source?.kind),
              )].join(" · ");
              return (
                <li key={step.index}>
                  <div className="kx-row-body">
                    <strong>{heading}</strong>
                    {!!step.verifiedChanges?.length && (
                      <details
                        className="kx-disclosure kx-receipt-change"
                        open={applied || undefined}
                      >
                        <summary>
                          {countLabel(
                            step.verifiedChanges.length,
                            "verified change",
                          )}
                        </summary>
                        {step.verifiedChanges.map(({ field, value }) => (
                          <div key={field}>
                            {fields.length !== 1 && (
                              <strong>{fieldLabel(field, step.source?.kind)}</strong>
                            )}
                            <p className="plan-wording">{value || "Cleared"}</p>
                          </div>
                        ))}
                      </details>
                    )}
                    {!practice && step.source && step.approvedChanges?.map(({ field, current, value }) => (
                      <div key={field} className="kx-approved-change">
                        {fields.length !== 1 && <strong>{fieldLabel(field, step.source!.kind)}</strong>}
                        <FocusedDiff approved choice={{
                          source: step.source!, field, base: current, current, proposed: value, conflict: false,
                        }} />
                      </div>
                    ))}
                    {!practice && applied && step.hasEvidence && (
                      <PublishedEvidence
                        key={receipt.id + ":" + step.index}
                        publicationId={receipt.id}
                        step={step.index}
                      />
                    )}
                    {url && !verifiedLinks.has(url) && (
                      <NativeRecordLink href={url} className="text-link">
                        Open in{" "}
                        {step.source?.kind === "jira" ? "Jira" : "Confluence"}{" "}

                      </NativeRecordLink>
                    )}
                  </div>
                  {!verified && <Status
                    tone={
                      applied
                        ? "success"
                        : step.status === "pending"
                          ? "info"
                          : "warning"
                    }
                  >
                    {stepLabels[step.status]}
                  </Status>}
                </li>
              );
            })}
          </ol>
          {practice ? (
            <div className="live-heading-actions">
              {publishAction}
              {reviewAction}
            </div>
          ) : (
            <div className="kx-review-footer">
              {publishError && <Feedback kind="error"><ErrorNotice error={publishError} /></Feedback>}
              <div className="kx-review-footer-actions">
                <div className="kx-actions">
                  {publishAction}
                  {!showReviewNearSummary && reviewAction}
                </div>
              </div>
              {!!verifiedLinks.size && (
                <div className="kx-actions" aria-label="Verified records">
                  {[...verifiedLinks].map(([url, { kind, label }]) => {
                    const product = kind === "jira" ? "Jira" : "Confluence";
                    return (
                      <NativeRecordLink
                        key={url}
                        href={url}
                        className="text-link"
                        label={verifiedLinks.size > 1 ? "Open " + label + " in " + product : undefined}
                      >
                        Open in {product}
                      </NativeRecordLink>
                    );
                  })}
                  {[...verifiedLinks.values()].some(({ kind }) => kind === "jira") && (
                    <p className="kx-meta">See it in Jira under Activity → History.</p>
                  )}
                </div>
              )}
            </div>
          )}
          <WorkspaceTimeline
            proposalId={receipt.proposalId}
            label={practice ? "See review history" : "Activity"}
          />
        </>
      )}
    </section>
    </>
  );
}

const eventLabels = {
  user_message: "User message",
  agent_message: "Agent message",
  turn_started: "Turn started",
  turn_completed: "Turn completed",
  tool_completed: "Tool completed",
  files_changed: "Files changed",
  turn_failed: "Turn failed",
};

export function WorkspaceSession({ id }: { id: string }) {
  const [detail, setDetail] = useState<RunDetail>();
  const [error, setError] = useState<UiError | string>("");
  const [notice, setNotice] = useState("");
  const [question, setQuestion] = useState("");
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [excluded, setExcluded] = useState<number[]>([]);
  const [remove, setRemove] = useState(false);
  const [session, setSession] = useState<SessionExport>();
  const [busy, setBusy] = useState(true);
  async function load() {
    setDetail(await workspaceRequest<RunDetail>("run", { runId: id }));
  }
  useEffect(() => {
    setBusy(true);
    load()
      .catch((err) => setError(projectError(err, "open this request")))
      .finally(() => setBusy(false));
  }, [id]);
  async function perform(work: () => Promise<void>) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await work();
    } catch (err) {
      setError(projectError(err, "update this request"));
    } finally {
      setBusy(false);
    }
  }
  const visibleEvents = session?.events ?? detail?.session?.events;
  return (
    <section className="card padded-card workspace-card">
      <div className="kx-panel-header">
        <h2>{detail?.run.objective ?? "Agent request"}</h2>
        {detail?.visible && (
          <MoreActions label="More request actions">
            <CopyReference reference={"projectId: " + runtime.projectId + "\nrunId: " + id} />
            {detail.own && (
              <>
          <Button
            size="small"
            disabled={busy}
            onClick={() =>
              void perform(async () => {
                type Context = {
                  sources: Array<{ source: { kind: string; id: string } }>;
                  [key: string]: unknown;
                };
                type Part = {
                  body?: string;
                  status: string;
                  nextOffset: number | null;
                  [key: string]: unknown;
                };
                const pack = await workspaceRequest<Context>("context", {
                  runId: id,
                });
                const sources = [];
                for (const item of pack.sources) {
                  const first = await workspaceRequest<Part>("context", {
                    runId: id,
                    source: item.source,
                  });
                  if (first.status !== "captured")
                    throw new Error(
                      "A source became unavailable. Request a fresh context pack.",
                    );
                  let body = first.body ?? "";
                  let offset = first.nextOffset;
                  while (typeof offset === "number") {
                    const part = await workspaceRequest<Part>("context", {
                      runId: id,
                      source: item.source,
                      offset,
                    });
                    if (part.status !== "captured")
                      throw new Error(
                        "A source became unavailable. Request a fresh context pack.",
                      );
                    body += part.body ?? "";
                    offset = part.nextOffset;
                  }
                  sources.push({
                    ...item,
                    ...first,
                    body,
                    nextOffset: null,
                  });
                }
                downloadJson("kinlet-context-" + id.slice(0, 8) + ".json", {
                  ...pack,
                  sources,
                });
                setNotice("Task data downloaded.");
              })
            }
          >
            Download task data
          </Button>
          <label className="workspace-form">
            Attach agent session
            <input
              type="file"
              accept=".json"
              disabled={busy}
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                setSession(undefined);
                if (file)
                  void perform(async () => {
                    if (file.size > 96 * 1024)
                      throw new Error(
                        "Choose a session file under 96 KB.",
                      );
                    const value = JSON.parse(
                      await file.text(),
                    ) as SessionExport;
                    if (
                      value.format !== "kinlet.codex-session.v1" ||
                      value.runId !== id ||
                      !Array.isArray(value.events)
                    )
                      throw new Error(
                        "Choose a Kinlet session file for this request.",
                      );
                    if (
                      !value.events.every(
                        (event) =>
                          event &&
                          event.kind in eventLabels &&
                          typeof event.at === "string" &&
                          (event.text === undefined ||
                            typeof event.text === "string"),
                      )
                    )
                      throw new Error(
                        "The file contains an unsupported session event.",
                      );
                    setExcluded([]);
                    setSession(value);
                  });
              }}
            />
          </label>
          {session && (
            <Button
              variant="primary"
              disabled={busy}
              onClick={() =>
                void perform(async () => {
                  await workspaceRequest("importSession", {
                    runId: id,
                    session: {
                      ...session,
                      events: session.events.filter(
                        (_, i) => !excluded.includes(i),
                      ),
                    },
                  });
                  setSession(undefined);
                  await load();
                  setNotice("The session was added to this workspace.");
                })
              }
            >
              Share selected session events
            </Button>
          )}
              </>
            )}
          </MoreActions>
        )}
      </div>
      {detail?.visible && (
        <AgentInstructions runId={id} objective={detail.run.objective ?? ""} />
      )}
      {error && (
        <p role="alert" className="live-error">
          <ErrorNotice error={error} />
        </p>
      )}
      {notice && <p role="status">{notice}</p>}

      {busy && <p role="status">Reading session…</p>}
      {detail && !detail.visible && (
        <p>
          This account can see the request. Access to its tasks and pages is required to
          view the session.
        </p>
      )}
      {detail?.visible && (
        <details className="kx-disclosure">
          <summary>Questions for the team</summary>
          {detail.own && (
            <form
              className="workspace-form"
              onSubmit={(event) => {
                event.preventDefault();
                void perform(async () => {
                  await workspaceRequest("ask", {
                    runId: id,
                    requestId: crypto.randomUUID(),
                    question,
                  });
                  setQuestion("");
                  await load();
                });
              }}
            >
              <label>
                Ask the team
                <textarea
                  value={question}
                  rows={2}
                  maxLength={600}
                  required
                  disabled={busy}
                  onChange={(event) => setQuestion(event.target.value)}
                />
              </label>
              <Button type="submit" disabled={busy || !question.trim()}>
                Post question
              </Button>
            </form>
          )}
          {detail.questions?.map((item) => (
            <article key={item.id} className="workspace-choice">
              <p>{item.question}</p>
              {item.answer ? (
                <p>{item.answer}</p>
              ) : (
                <form
                  className="workspace-form"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void perform(async () => {
                      await workspaceRequest("answer", {
                        questionId: item.id,
                        answer: answers[item.id],
                      });
                      await load();
                    });
                  }}
                >
                  <label>
                    Answer
                    <textarea
                      required
                      rows={2}
                      maxLength={600}
                      value={answers[item.id] ?? ""}
                      disabled={busy}
                      onChange={(event) =>
                        setAnswers({
                          ...answers,
                          [item.id]: event.target.value,
                        })
                      }
                    />
                  </label>
                  <Button
                    type="submit"
                    disabled={busy || !answers[item.id]?.trim()}
                  >
                    Save answer
                  </Button>
                </form>
              )}
            </article>
          ))}
        </details>
      )}
      {detail?.session &&
        detail.canRemove &&
        (remove ? (
          <div className="live-heading-actions">
            <p>Remove the shared session from Kinlet?</p>
            <Button disabled={busy} onClick={() => setRemove(false)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              disabled={busy}
              onClick={() =>
                void perform(async () => {
                  await workspaceRequest("removeSession", { runId: id });
                  setRemove(false);
                  await load();
                  setNotice("Shared session removed.");
                })
              }
            >
              Remove shared session
            </Button>
          </div>
        ) : (
          <Button disabled={busy} onClick={() => setRemove(true)}>
            Remove shared session…
          </Button>
        ))}
      {visibleEvents && (
        <>
          <h3>
            {session ? "Preview before sharing" : "Shared session events"}
          </h3>
          <p className="muted">
            File and tool events show what the agent reported while it worked.
          </p>
          <ol>
            {visibleEvents.map((item, i) => (
              <li key={i}>
                {session && (
                  <label>
                    <input
                      type="checkbox"
                      checked={!excluded.includes(i)}
                      disabled={busy}
                      onChange={(event) => {
                        const keep = event.target.checked;
                        setExcluded((previous) =>
                          keep
                            ? previous.filter((index) => index !== i)
                            : [...previous, i],
                        );
                      }}
                    />{" "}
                    Share event {i + 1}
                  </label>
                )}
                <strong>{eventLabels[item.kind]}</strong> ·{" "}
                {projectDate(item.at)}
                {item.text && <p className="plan-wording">{item.text}</p>}
              </li>
            ))}
          </ol>
        </>
      )}
    </section>
  );
}

export function codexInstructions(runId: string, objective: string) {
  return [
    "Use the Kinlet tools in Atlassian MCP for this task.",
    "Read the Kinlet project context for Jira project " +
      runtime.projectId +
      " and run " +
      runId +
      ". Include your own name, such as Codex or Claude Code, as agentName.",
    "Task: " + objective,
    "Read the branch’s saved versions. Quote the exact evidence for each required field and respect any repair scope. Save the draft and submit the proposal in Kinlet. Do not edit Jira or Confluence directly.",
  ].join("\n\n");
}

export function AgentInstructions({
  runId,
  objective,
  onOpenKinlet,
}: {
  runId: string;
  objective: string;
  onOpenKinlet?: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const [clipboardFailed, setClipboardFailed] = useState(false);
  const text = codexInstructions(runId, objective);
  return (
    <div className="kx-callout kx-agent-handoff">
      <h3>Give this to your agent</h3>
      <p>Paste these instructions into Codex or Claude Code. Its proposal appears in Reviews.</p>
      <div className="kx-actions">
        <Button
          variant="primary"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(text);
              setCopied(true);
              setClipboardFailed(false);
            } catch {
              setClipboardFailed(true);
            }
          }}
        >
          {copied ? (
            <Check size={16} aria-hidden="true" />
          ) : (
            <Copy size={16} aria-hidden="true" />
          )}
          {copied ? "Copied" : "Copy agent instructions"}
        </Button>
        {onOpenKinlet ? (
          <button type="button" className="text-link" onClick={onOpenKinlet}>Open Kinlet reviews</button>
        ) : (
          <Link className="text-link" to="/jira?view=agents&connect=1">How to connect an agent</Link>
        )}
      </div>
      {copied && (
        <span className="kx-meta" role="status">
          Instructions copied.
        </span>
      )}
      {clipboardFailed && <Feedback>Copy the instructions below.</Feedback>}
      {clipboardFailed && (
        <textarea
          aria-label="Agent instructions"
          rows={7}
          readOnly
          value={text}
        />
      )}
    </div>
  );
}

type RetentionSetting = { days: number | null; hasExpired: boolean };

export function WorkspaceRetention({ canManage = true }: { canManage?: boolean } = {}) {
  const labelId = useId();
  const [policy, setPolicy] = useState<RetentionSetting>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<UiError>();
  const [notice, setNotice] = useState("");

  useEffect(() => {
    let active = true;
    workspaceRequest<RetentionSetting>("retention").then(
      (value) => { if (active) setPolicy(value); },
      (reason) => { if (active) setError(projectError(reason, "load session retention")); },
    );
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (notice !== "Saved") return;
    const timer = window.setTimeout(() => setNotice(""), 2000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  async function update(work: () => Promise<void>, action: string) {
    setBusy(true);
    setError(undefined);
    setNotice("");
    try {
      await work();
    } catch (reason) {
      setError(projectError(reason, action));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="kx-setting-row">
      <div>
        <strong id={labelId}>Keep attached agent sessions</strong>
        <p>Sessions attached to agent requests are hidden after this.</p>
      </div>
      <div className="kx-setting-control">
        {canManage && policy ? (
          <select
            aria-labelledby={labelId}
            value={policy.days ?? "keep"}
            disabled={busy}
            onChange={(event) => {
              const value = event.target.value;
              void update(async () => {
                const saved = await workspaceRequest<RetentionSetting>("saveRetention", {
                  days: value === "keep" ? null : Number(value),
                });
                setPolicy(saved);
                setNotice("Saved");
              }, "save session retention");
            }}
          >
            <option value="keep">Until removed</option>
            {[30, 90, 365].map((day) => <option key={day} value={day}>{day} days</option>)}
          </select>
        ) : <span>{policy ? policy.days === null ? "Until removed" : countLabel(policy.days, "day") : error ? "Unavailable" : "Loading…"}</span>}
        {notice && <span role="status">{notice}</span>}
        {canManage && policy?.hasExpired && (
          <button type="button" className="text-link kx-setting-link" disabled={busy}
            onClick={() => void update(async () => {
              const result = await workspaceRequest<{ count: number }>("removeExpiredSessions");
              setPolicy(await workspaceRequest<RetentionSetting>("retention"));
              setNotice("Removed " + countLabel(result.count, "expired session") + ".");
            }, "delete expired sessions")}
          >Delete expired sessions</button>
        )}
      </div>
      {error && <p className="kx-setting-result" role="alert"><ErrorNotice error={error} /></p>}
    </div>
  );
}

export function WorkspaceDecisionSearch({
  onOpen,
  onBranch,
}: {
  onOpen: (id: string) => void;
  onBranch: (id: string) => Promise<void>;
}) {
  type Hit = {
    publicationId: string;
    title: string;
    reason: string;
    project?: string;
  };
  const [query, setQuery] = useState("");
  const [sourceProject, setSourceProject] = useState("");
  const [selected, setSelected] = useState<Hit>();
  const [destination, setDestination] = useState("");
  const [draftName, setDraftName] = useState("");
  const reuseRequest = useRef<{ key: string; id: string } | null>(null);
  const [hits, setHits] = useState<Hit[]>();
  const [error, setError] = useState<UiError | string>("");
  const [busy, setBusy] = useState(false);
  function resetResults() {
    setError("");
    setHits(undefined);
    setSelected(undefined);
  }
  async function search(event: FormEvent) {
    event.preventDefault();
    if (!query.trim() || busy) return;
    setBusy(true);
    resetResults();
    try {
      const project = sourceProject.trim().toUpperCase();
      const result = await workspaceRequest<{ hits: Hit[] }>(
        project ? "searchOtherDecisions" : "searchApprovals",
        { query, sourceProject: project },
      );
      setHits(result.hits);
    } catch (err) {
      setError(projectError(err, "search for decisions"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <details>
      <summary>Search approval reasons</summary>
      <form className="workspace-form" onSubmit={search}>
        <label>
          Source project key (optional)
          <input
            value={sourceProject}
            disabled={busy}
            placeholder="This project"
            onChange={(event) => {
              setSourceProject(event.target.value);
              resetResults();
            }}
          />
        </label>
        <label>
          Words from the reviewer’s reason
          <input
            value={query}
            disabled={busy}
            maxLength={200}
            onChange={(event) => {
              setQuery(event.target.value);
              resetResults();
            }}
          />
        </label>
        <Button type="submit" disabled={busy || !query.trim()}>
          {busy && !selected ? "Searching…" : "Search approvals"}
        </Button>
      </form>
      {error && <p role="alert"><ErrorNotice error={error} /></p>}
      {hits?.length === 0 && (
        <p>No matching approvals among recent publications.</p>
      )}
      {!!hits?.length && (
        <ul className="workspace-records">
          {hits.map((hit) => (
            <li key={hit.publicationId}>
              <strong>{hit.title}</strong>
              {!hit.project && (
                <Button
                  variant="ghost"
                  onClick={() => onOpen(hit.publicationId)}
                >
                  Open receipt
                </Button>
              )}
              <Button
                size="small"
                onClick={() => {
                  setSelected(hit);
                  setDraftName("Reuse approved decision");
                }}
              >
                Reuse in this project
              </Button>
              <span>{hit.reason}</span>
            </li>
          ))}
        </ul>
      )}
      {selected && (
        <form
          className="workspace-form"
          onSubmit={async (event) => {
            event.preventDefault();
            setBusy(true);
            setError("");
            const project = selected.project ?? runtime.projectId;
            const ticket = destination.trim().toUpperCase();
            const name = draftName.trim();
            const key = JSON.stringify([
              project,
              selected.publicationId,
              ticket,
              name,
            ]);
            if (reuseRequest.current?.key !== key)
              reuseRequest.current = { key, id: crypto.randomUUID() };
            try {
              const branch = await workspaceRequest<{ id: string }>(
                "reuseDecision",
                {
                  project,
                  ticket,
                  name,
                  publicationId: selected.publicationId,
                  requestId: reuseRequest.current.id,
                },
              );
              await onBranch(branch.id);
            } catch (err) {
              setError(projectError(err, "reuse this decision"));
            } finally {
              setBusy(false);
            }
          }}
        >
          <label>
            Destination ticket
            <input
              required
              value={destination}
              onChange={(event) => setDestination(event.target.value)}
            />
          </label>
          <label>
            Branch name
            <input
              required
              maxLength={100}
              value={draftName}
              onChange={(event) => setDraftName(event.target.value)}
            />
          </label>
          <Button
            type="submit"
            disabled={busy || !destination.trim() || !draftName.trim()}
          >
            Create draft from decision
          </Button>
        </form>
      )}
    </details>
  );
}
