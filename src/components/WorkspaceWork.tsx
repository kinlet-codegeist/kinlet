import { CopyReference, ErrorNotice, projectError, type UiError } from "./ErrorNotice";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Button } from "./ui";
import { Check, Copy, ExternalLink, LockKeyhole } from "lucide-react";
import { Link } from "react-router-dom";
import {
  Feedback,
  Status,
  nativeRecordUrl,
  NativeRecordLink,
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
import { downloadJson } from "../platform/download";
import { FieldDifference } from "./CheckpointComparison";
import { CitationList, WorkspaceTimeline } from "./WorkspaceEvidence";

type Preview = {
  name: string;
  choices: ReviewChoice[];
  repairs?: VerifiedRepair[];
  unavailable: number;
  checkpointId?: string;
};
type Receipt = {
  id: string;
  proposalId: string;
  reason: string;
  approvedAt: string;
  heldAtApproval?: number;
  canContinue: boolean;
  fieldApproval?: boolean;
  steps: Array<{
    index: number;
    label: string;
    status: PublicationStep["status"];
    field?: ReviewChoice["field"];
    source?: SourceRef;
    taskKey?: string;
    hasEvidence?: boolean;
    verifiedChanges?: Array<{ field: ReviewChoice["field"]; value: string }>;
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
  pending: "Ready to publish",
  applied: "Published",
  already_present: "Already matches",
  verification_required: "Needs verification",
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
const holdMessage = {
  evidence_changed:
    "A required quote changed or could not be matched uniquely.",
  evidence_unavailable:
    "Evidence is unavailable. Restore access, then refresh the review.",
  disputed:
    "The supporting evidence conflicts. Resolve it in a follow-up branch.",
  evidence_required: "Add the required evidence before approving this edit.",
};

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

function FocusedDiff({ choice }: { choice: ReviewChoice }) {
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
            <h4>{removal ? "Text to remove" : "Text to replace"}</h4>
            <p>{clip(delta.before)}</p>
          </div>
        )}
        {delta.after && (
          <div className="kx-diff-after">
            <h4>{addition ? "Text to add" : "Replacement text"}</h4>
            <p>{clip(delta.after)}</p>
          </div>
        )}
      </div>
      {addition && (
        <p className="kx-meta">
          {choice.current.trim()
            ? `Existing ${field} text stays as it is.`
            : `This ${field} is currently empty.`}
        </p>
      )}
      {!delta.before && !delta.after && (
        <p className="kx-meta">Compare full versions to see spacing changes.</p>
      )}
      {(addition ||
        removal ||
        isExcerpt ||
        choice.conflict ||
        delta.before.length > 1000 ||
        delta.after.length > 1000) && (
        <details className="kx-disclosure">
          <summary>Compare full versions</summary>
          <div className="proposal-passages">
            <section>
              <h4>Saved version</h4>
              <p className="plan-wording">{choice.base || "Empty"}</p>
            </section>
            <section>
              <h4>Current version</h4>
              <p className="plan-wording">{choice.current || "Empty"}</p>
            </section>
            <section>
              <h4>Proposed</h4>
              <p className="plan-wording">{choice.proposed || "Empty"}</p>
            </section>
          </div>
        </details>
      )}
    </>
  );
}

type EvidenceComparison = { saved: Observation; current: Observation };

export function SupportingRequirement({
  cite,
  checkpointId,
  compareVersions,
  readComparison,
}: {
  cite: CitationReview;
  checkpointId?: string;
  compareVersions?: boolean;
  readComparison?: (source: SourceRef) => Promise<EvidenceComparison>;
}) {
  const [comparison, setComparison] = useState<EvidenceComparison>();
  const [error, setError] = useState<UiError | string>("");
  const [busy, setBusy] = useState(false);
  const url = cite.source && nativeRecordUrl(cite.source, cite.taskKey);
  const sourceUpdated =
    cite.status === "current" &&
    !!cite.savedVersion &&
    !!cite.version &&
    cite.version !== cite.savedVersion;
  async function load() {
    if (!checkpointId || !cite.source) return;
    setBusy(true);
    setError("");
    try {
      setComparison(
        await (readComparison?.(cite.source) ??
          workspaceRequest("compare", { baseId: checkpointId, source: cite.source })),
      );
    } catch (error) {
      setError(projectError(error, "compare the supporting requirement"));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="kx-evidence">
      <div className="kx-meta">
        <strong>
          {cite.required ? "Required evidence" : "Supporting evidence"}
        </strong>
        <Status tone={cite.status === "current" ? "neutral" : "warning"}>
          {
            {
              current: "Quote still matches",
              changed: "Quote changed",
              ambiguous: "Multiple matches",
              unavailable: "Unavailable",
            }[cite.status]
          }
        </Status>
      </div>
      {cite.label && (
        <p>
          {url ? (
            <NativeRecordLink className="text-link" href={url}>
              {cite.label} <ExternalLink size={13} aria-hidden="true" />
            </NativeRecordLink>
          ) : (
            cite.label
          )}
        </p>
      )}
      {cite.quote && (
        <blockquote>
          <small>
            {cite.status === "current" ? "Quoted text" : "Earlier text"}
            {cite.savedVersion ? " · v" + cite.savedVersion : ""}
          </small>
          {cite.quote}
        </blockquote>
      )}
      {sourceUpdated && <p>The source changed since this quote was saved.</p>}
      {(cite.status !== "current" || sourceUpdated) &&
        cite.source &&
        checkpointId &&
        !comparison && (
          <div className="kx-actions">
            <Button size="small" disabled={busy} onClick={() => void load()}>
              {busy
                ? "Loading…"
                : sourceUpdated || compareVersions
                  ? "Compare source versions"
                  : "Read current version" +
                    (cite.version ? " · v" + cite.version : "")}
            </Button>
          </div>
        )}
      {error && <Feedback kind="error"><ErrorNotice error={error} /></Feedback>}
      {comparison &&
        (comparison.current.status !== "captured" ? (
          <Feedback>
            The current source is unavailable or too large to display.
          </Feedback>
        ) : (sourceUpdated || compareVersions) && comparison.saved.status === "captured" ? (
          <FieldDifference
            label="Source text changes"
            versionsLabel="Read both versions"
            before={[
              comparison.saved.version.title,
              plainText(comparison.saved.version.body),
            ]
              .filter(Boolean)
              .join("\n\n")}
            after={[
              comparison.current.version.title,
              plainText(comparison.current.version.body),
            ]
              .filter(Boolean)
              .join("\n\n")}
            earlierLabel={
              "Earlier version · v" + comparison.saved.version.version
            }
            laterLabel={
              "Current version · v" + comparison.current.version.version
            }
          />
        ) : (
          <details className="kx-disclosure" open>
            <summary>
              Current version · v{comparison.current.version.version}
            </summary>
            {(sourceUpdated || compareVersions) && (
              <Feedback>The earlier version is unavailable.</Feedback>
            )}
            <p className="plan-wording">
              {plainText(comparison.current.version.body) ||
                comparison.current.version.title}
            </p>
          </details>
        ))}
    </div>
  );
}

function sharedCitationKey(cite: CitationReview) {
  if (!cite.source || !cite.quote || cite.status === "unavailable") return;
  return JSON.stringify([
    sourceKey(cite.source), cite.quote, cite.savedVersion, cite.version, cite.status,
  ]);
}

export function WorkspaceProposalReview({
  id,
  onApproved,
  onBranch,
  practice = false,
}: {
  id: string;
  practice?: boolean;
  onApproved: (id: string) => Promise<void>;
  onBranch: (id: string) => Promise<void>;
}) {
  const [preview, setPreview] = useState<Preview>();
  const [selected, setSelected] = useState<string[]>([]);
  const [follow, setFollow] = useState<string[]>([]);
  const [followName, setFollowName] = useState("");
  const followRequest = useRef<{ key: string; id: string } | null>(null);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<UiError | string>("");
  const [busy, setBusy] = useState(true);
  const attempt = useRef<{ key: string; requestId: string } | null>(null);
  const evidenceId = useId();
  const comparisons = useRef(new Map<string, Promise<EvidenceComparison>>());
  function readComparison(source: SourceRef) {
    const key = JSON.stringify([preview?.checkpointId, sourceKey(source)]);
    const cached = comparisons.current.get(key);
    if (cached) return cached;
    const request = workspaceRequest<EvidenceComparison>("compare", {
      baseId: preview?.checkpointId,
      source,
    }).catch((error) => {
      if (comparisons.current.get(key) === request) comparisons.current.delete(key);
      throw error;
    });
    comparisons.current.set(key, request);
    return request;
  }
  async function load() {
    setBusy(true);
    setError("");
    setSelected([]);
    setFollow([]);
    comparisons.current.clear();
    try {
      setPreview(
        await workspaceRequest<Preview>("previewProposal", { proposalId: id }),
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
    preview?.choices.filter((item) => selected.includes(item.id)) ?? [];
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
          label: fieldLabel(choice.field, choice.source.kind) + " · " + choice.label,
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
  async function approve(event: FormEvent) {
    event.preventDefault();
    const selection = approved.map(({ id, evidence }) => ({ id, evidence }));
    const key = JSON.stringify([id, reason.trim(), selection]);
    if (attempt.current?.key !== key)
      attempt.current = { key, requestId: crypto.randomUUID() };
    setBusy(true);
    setError("");
    try {
      const result = await workspaceRequest<{ id: string }>("approve", {
        proposalId: id,
        requestId: attempt.current.requestId,
        reason,
        selection,
      });
      await onApproved(result.id);
    } catch (err) {
      setError(projectError(err, "approve the selected edits"));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="card padded-card workspace-card kx-review">
      <div className="live-heading">
        <h2>{preview?.name ?? "Review proposal"}</h2>
        <Button disabled={busy} onClick={() => void load()}>
          {practice ? "Check for updates" : "Refresh review"}
        </Button>
      </div>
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
              {countLabel(
                summary.conflict,
                "edit needs a comparison",
                "edits need a comparison",
              )}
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
            <section aria-label="Verified repairs">
              <h3>Verified repairs</h3>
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
            <section aria-label="Shared evidence">
              <h3>Shared evidence</h3>
              {groups.map(([key, { cite, fields }], index) => (
                <section key={key} id={evidenceLinks.get(key)?.id} tabIndex={-1} className="kx-evidence-group">
                  <h4>Evidence {index + 1}</h4>
                  <SupportingRequirement
                    cite={{ ...cite, required: [...fields.values()].some(({ required }) => required) }}
                    checkpointId={preview.checkpointId}
                    readComparison={readComparison}
                    compareVersions
                  />
                  <ul className="kx-list" aria-label="Edits citing this evidence">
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
                  <div>
                    <h3>{field}</h3>
                    {!practice && (
                      <p className="kx-meta">
                        {sourceLabel(choice.source, choice.label)}
                      </p>
                    )}
                  </div>
                  {!practice && (
                    <Status tone={state === "ready" ? "success" : "warning"}>
                      {state === "held" && (
                        <LockKeyhole size={12} aria-hidden="true" />
                      )}
                      {state === "conflict"
                        ? field +
                          " changed in " +
                          (choice.source.kind === "jira"
                            ? "Jira"
                            : "Confluence")
                        : reviewStateLabel[state]}
                    </Status>
                  )}
                </div>
                {choice.hold && (
                  <p className="kx-review-note">{holdMessage[choice.hold]}</p>
                )}
                {choice.conflict && (
                  <p className="kx-review-note">
                    Compare the current {field.toLowerCase()} with the proposed
                    text before deciding whether to approve this edit.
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
                            {cite.required ? "Required" : "Supporting"} · Read evidence {target.number}
                          </Button>
                        );
                      return (
                        <SupportingRequirement
                          key={JSON.stringify([index, cite.source, cite.quote, cite.status, cite.savedVersion, cite.version])}
                          cite={cite}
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
                {choice.available && (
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
                        ? "Approve despite the change to this " +
                          field.toLowerCase()
                        : "Approve " + field.toLowerCase()}
                  </label>
                )}
                {choice.hold === "evidence_changed" && (
                  <Button
                    variant={practice ? "ghost" : "primary"}
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true);
                      setError("");
                      try {
                        const branch = await workspaceRequest<{ id: string }>(
                          "repair",
                          { proposalId: id, fieldId: choice.id },
                        );
                        await onBranch(branch.id);
                      } catch (err) {
                        setError(projectError(err, "start this repair"));
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    {practice
                      ? "Write a replacement"
                      : "Revise " + field.toLowerCase()}
                  </Button>
                )}
                {!practice &&
                  choice.hold !== "evidence_unavailable" &&
                  (choice.hold ||
                    choice.conflict ||
                    (choice.citations?.length ?? 0) >= 2) && (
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
                      />{" "}
                      Include in a follow-up branch
                    </label>
                  )}
                {!practice &&
                  !choice.hold &&
                  (choice.citations?.length ?? 0) >= 2 && (
                    <Button
                      size="small"
                      disabled={busy}
                      onClick={async () => {
                        setBusy(true);
                        setError("");
                        try {
                          await workspaceRequest("disputeEvidence", {
                            proposalId: id,
                            field: choice.id,
                          });
                          await load();
                        } catch (err) {
                          setError(projectError(err, "mark the evidence as conflicting"));
                          setBusy(false);
                        }
                      }}
                    >
                      Mark evidence as conflicting
                    </Button>
                  )}
              </article>
            );
          })}
          {preview.choices.some(({ available }) => available) && (
            <div className="kx-approval">
              {!practice && (
                <>
                  <h3>Approval</h3>
                  <p>
                    {approved.length
                      ? countLabel(approved.length, "edit selected") +
                        ". You can publish " +
                        (approved.length === 1 ? "it" : "them") +
                        " after approval."
                      : "Select the edits to approve."}
                  </p>
                </>
              )}
              <label>
                {practice
                  ? "Why does this change make sense?"
                  : "Reason for approval"}
                <textarea
                  value={reason}
                  rows={2}
                  maxLength={600}
                  required
                  disabled={busy}
                  onChange={(e) => setReason(e.target.value)}
                />
              </label>
              <Button
                type="submit"
                variant="primary"
                disabled={busy || !approved.length || !reason.trim()}
              >
                {practice
                  ? "Approve selected changes"
                  : "Approve selected edits"}
              </Button>
            </div>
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
            const key = JSON.stringify([followName.trim(), follow]);
            if (followRequest.current?.key !== key)
              followRequest.current = { key, id: crypto.randomUUID() };
            try {
              const branch = await workspaceRequest<{ id: string }>(
                "followUp",
                {
                  proposalId: id,
                  name: followName,
                  fields: follow,
                  requestId: followRequest.current.id,
                },
              );
              await onBranch(branch.id);
            } catch (err) {
              setError(projectError(err, "create the follow-up branch"));
            } finally {
              setBusy(false);
            }
          }}
        >
          <label>
            Follow-up branch name
            <input
              required
              maxLength={100}
              value={followName}
              onChange={(event) => setFollowName(event.target.value)}
            />
          </label>
          <Button type="submit" disabled={busy || !followName.trim()}>
            Create follow-up branch
          </Button>
        </form>
      )}
      <WorkspaceTimeline
        proposalId={id}
        label={practice ? "See review history" : undefined}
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
  const [result, setResult] = useState<PublishedEvidenceCheck>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<UiError | string>("");

  async function check() {
    setBusy(true);
    setResult(undefined);
    setError("");
    try {
      setResult(
        await workspaceRequest<PublishedEvidenceCheck>(
          "checkPublishedEvidence",
          { publicationId, step },
        ),
      );
    } catch (reason) {
      setError(projectError(reason, "compare the published evidence"));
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
            : "Check current evidence"}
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
              compareVersions
            />
          ))}
        </>
      )}
    </div>
  );
}

export function WorkspaceReceipt({
  id,
  onCheckpoint,
  onReview,
  onBranch,
  onApplied,
  practice = false,
}: {
  id: string;
  practice?: boolean;
  onCheckpoint: (id: string) => Promise<void>;
  onApplied?: () => void | Promise<void>;
  onReview: (id: string) => void;
  onBranch: (id: string) => Promise<void>;
}) {
  const [receipt, setReceipt] = useState<Receipt>();
  const [error, setError] = useState<UiError | string>("");
  const [busy, setBusy] = useState(true);
  const [reversalName, setReversalName] = useState("");
  const reversalRequest = useRef<{ name: string; id: string } | null>(null);
  async function load() {
    setReceipt(
      await workspaceRequest<Receipt>("publication", { publicationId: id }),
    );
  }
  async function perform(work: () => Promise<unknown>) {
    setBusy(true);
    setError("");
    try {
      await work();
    } catch (err) {
      setError(projectError(err, "complete this publication step"));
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
  const pendingCount =
    receipt?.steps.filter((step) => step.status === "pending").length ?? 0;
  const held = receipt?.steps.some((step) => step.status === "source_changed");
  const verified = !!receipt?.steps.length && !next && !held;
  const published = receipt?.steps.some((step) => step.status === "applied");
  const heldAtApproval = practice ? 0 : (receipt?.heldAtApproval ?? 0);
  const showReviewNearSummary = verified && heldAtApproval > 0;
  const reviewAction = receipt && (
    <Button onClick={() => onReview(receipt.proposalId)}>
      {held
        ? "Review remaining changes"
        : practice
          ? "See your review"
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
        step.source?.kind !== kind ||
        (step.status !== "applied" && step.status !== "already_present")
      )
        continue;
      const url = nativeRecordUrl(step.source, step.taskKey);
      if (url) verifiedLinks.set(url, { kind, label: step.label });
    }
  }
  return (
    <section className="card padded-card workspace-card kx-receipt">
      <div className="live-heading">
        <h2>
          {practice
            ? receipt && !next && !held
              ? "Change saved to Jira"
              : "Apply your approved change"
            : verified
              ? published
                ? "Published and verified"
                : "Already up to date"
              : held
                ? published
                  ? "Some edits were published"
                  : "Publication paused for review"
                : next?.status === "verification_required"
                  ? "Check the publication result"
                  : receipt
                    ? "Ready to publish"
                    : "Publication"}
        </h2>
        {!verified && (
          <Button disabled={busy} onClick={() => void perform(load)}>
            Refresh status
          </Button>
        )}
      </div>
      {busy && <p role="status">Checking publication…</p>}
      {error && (
        <p role="alert" className="live-error">
          <ErrorNotice error={error} />
        </p>
      )}
      {receipt && (
        <>
          {!practice && (
            <>
              <div className="kx-meta">
                <Status
                  tone={
                    verified
                      ? "success"
                      : held || next?.status === "verification_required"
                        ? "warning"
                        : "info"
                  }
                >
                  {verified
                    ? "Verified"
                    : held
                      ? "Review required"
                      : next?.status === "verification_required"
                        ? "Verification required"
                        : "Approved"}
                </Status>
                <span>
                  Approved{" "}
                  <time dateTime={receipt.approvedAt}>
                    {projectDate(receipt.approvedAt)}
                  </time>
                </span>
              </div>
              {next?.status === "pending" && (
                <Feedback>
                  {pendingCount === 1
                    ? "This edit is approved and ready to publish."
                    : "These edits are approved and ready to publish."}
                </Feedback>
              )}
              {next?.status === "verification_required" && (
                <Feedback>
                  An earlier attempt may have succeeded. Verify what was saved
                  before continuing.
                </Feedback>
              )}
              {!receipt.canContinue && !!next && (
                <Feedback>
                  The person who approved these edits can continue publication.
                </Feedback>
              )}
            </>
          )}
          {!!verifiedLinks.size && (
            <div className="kx-actions" aria-label="Verified records">
              {[...verifiedLinks].map(([url, { kind, label }]) => {
                const destination = kind === "jira" ? "Jira" : "Confluence";
                return (
                  <NativeRecordLink
                    key={url}
                    href={url}
                    className="button button-primary button-normal"
                    label={
                      verifiedLinks.size > 1
                        ? "Open " + label + " in " + destination
                        : undefined
                    }
                  >
                    Open in {destination}{" "}
                    <ExternalLink size={14} aria-hidden="true" />
                  </NativeRecordLink>
                );
              })}
            </div>
          )}
          {heldAtApproval > 0 && (
            <Feedback>
              {countLabel(heldAtApproval, "edit was", "edits were")} on hold
              when approval was recorded.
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
                step.source && nativeRecordUrl(step.source, step.taskKey);
              const applied =
                step.status === "applied" || step.status === "already_present";
              return (
                <li key={step.index}>
                  <div className="kx-row-body">
                    <strong>{step.label}</strong>
                    {step.field && !step.verifiedChanges?.length && (
                      <p className="kx-meta">
                        {fieldLabel(step.field, step.source?.kind)}
                      </p>
                    )}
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
                            <strong>
                              {fieldLabel(field, step.source?.kind)}
                            </strong>
                            <p className="plan-wording">{value || "Cleared"}</p>
                          </div>
                        ))}
                      </details>
                    )}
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
                        <ExternalLink size={13} aria-hidden="true" />
                      </NativeRecordLink>
                    )}
                  </div>
                  <Status
                    tone={
                      applied
                        ? "success"
                        : step.status === "pending"
                          ? "info"
                          : "warning"
                    }
                  >
                    {stepLabels[step.status]}
                  </Status>
                </li>
              );
            })}
          </ol>
          {!showReviewNearSummary && (
            <div className="live-heading-actions">
              {receipt.canContinue &&
                next &&
                next.status !== "source_changed" && (
                  <Button
                    disabled={busy}
                    variant="primary"
                    onClick={() =>
                      void perform(async () => {
                        await workspaceRequest("publishNext", {
                          publicationId: id,
                        });
                        await load();
                        await onApplied?.();
                      })
                    }
                  >
                    {next.status === "verification_required"
                      ? "Verify and continue"
                      : practice
                        ? "Publish to Jira"
                        : pendingCount > 1
                          ? "Publish next edit"
                          : "Publish approved edit"}
                  </Button>
                )}
              {reviewAction}
            </div>
          )}
          {!practice && verified && (
            <details className="kx-disclosure">
              <summary>Save a project version</summary>
              <Button
                variant="secondary"
                disabled={busy}
                onClick={() =>
                  void perform(async () => {
                    await workspaceRequest("capturePublished", {
                      publicationId: id,
                    });
                    await onCheckpoint(id);
                  })
                }
              >
                Save publication result
              </Button>
            </details>
          )}
          {!practice &&
            !next &&
            !held &&
            receipt.steps.some(({ status }) => status === "applied") && (
              <details>
                <summary>Prepare a reversal proposal</summary>
                <p>
                  Start a draft to undo the verified change. It goes through
                  review before any update is published.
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
                      const branch = await workspaceRequest<{ id: string }>(
                        "reversePublication",
                        { publicationId: id, name, requestId },
                      );
                      await onBranch(branch.id);
                    });
                  }}
                >
                  <label>
                    Reversal branch name
                    <input
                      required
                      maxLength={100}
                      value={reversalName}
                      onChange={(event) => setReversalName(event.target.value)}
                    />
                  </label>
                  <Button type="submit" disabled={busy || !reversalName.trim()}>
                    Create reversal draft
                  </Button>
                </form>
              </details>
            )}
          <WorkspaceTimeline
            proposalId={receipt.proposalId}
            label={practice ? "See review history" : undefined}
          />
        </>
      )}
    </section>
  );
}

const eventLabels = {
  user_message: "User message",
  agent_message: "Codex message",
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
      .catch((err) => setError(projectError(err, "open this agent task")))
      .finally(() => setBusy(false));
  }, [id]);
  async function perform(work: () => Promise<void>) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await work();
    } catch (err) {
      setError(projectError(err, "update this agent task"));
    } finally {
      setBusy(false);
    }
  }
  const visibleEvents = session?.events ?? detail?.session?.events;
  return (
    <section className="card padded-card workspace-card">
      <div className="kx-panel-header">
        <h2>{detail?.run.objective ?? "Codex task"}</h2>
        {detail && (
          <Status tone={detail.visible ? "info" : "warning"}>
            {!detail.visible
              ? "Source access required"
              : detail.session
                ? "Session shared"
                : "Ready to copy"}
          </Status>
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
          This account can see the run reference. Source access is required to
          view the session.
        </p>
      )}
      {detail?.visible && (
        <details className="kx-disclosure">
          <summary>Advanced options</summary>
          <p>
            <CopyReference reference={"projectId: " + runtime.projectId + "\nrunId: " + id} />
          </p>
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
                    setNotice("Context downloaded.");
                  })
                }
              >
                Download context (JSON)
              </Button>
              <label className="workspace-form">
                Upload a Codex session export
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
                            "Choose a session export under 96 KB.",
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
                            "Choose a Kinlet export for this run.",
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
                            "The export contains an unsupported session event.",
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
        </details>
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
            <p>Remove the shared session export from Kinlet?</p>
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
                  setNotice("Shared session export removed.");
                })
              }
            >
              Remove session export
            </Button>
          </div>
        ) : (
          <Button disabled={busy} onClick={() => setRemove(true)}>
            Remove shared export…
          </Button>
        ))}
      {visibleEvents && (
        <>
          <h3>
            {session ? "Preview before sharing" : "Recorded session events"}
          </h3>
          <p className="muted">
            File and tool events show what Codex reported during the run.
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
  const text = [
    "Use the Kinlet tools in Atlassian MCP for this task.",
    "Read the Kinlet project context for Jira project " +
      runtime.projectId +
      " and run " +
      runId +
      ".",
    "Task: " + objective,
    "Read the branch’s saved versions. Quote the exact evidence for each required field and respect any repair scope. Save the draft and submit the proposal in Kinlet. Do not edit Jira or Confluence directly.",
  ].join("\n\n");
  return (
    <div className="kx-callout kx-agent-handoff">
      <h3>Open the task in Codex</h3>
      {onOpenKinlet ? (
        <p>
          Connect Atlassian MCP in Codex and paste these instructions into a
          task. When Codex submits the proposal,{" "}
          <button type="button" className="text-link" onClick={onOpenKinlet}>
            open Kinlet
          </button>{" "}
          and look in Reviews.
        </p>
      ) : (
        <p>
          Connect Atlassian MCP in Codex, paste these instructions into a task,
          and look for the submitted proposal in{" "}
          <Link className="text-link" to="/jira?view=project-reviews">Reviews</Link>.
        </p>
      )}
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
          {copied ? "Copied" : "Copy Codex instructions"}
        </Button>
        <Link className="text-link" to="/jira?view=agents">
          Connection guidance
        </Link>
      </div>
      {copied && (
        <span className="kx-meta" role="status">
          Instructions copied.
        </span>
      )}
      {clipboardFailed && <Feedback>Copy the instructions below.</Feedback>}
      <details className="kx-disclosure" open={clipboardFailed || undefined}>
        <summary>Show instructions</summary>
        <textarea
          aria-label="Codex instructions"
          rows={7}
          readOnly
          value={text}
        />
      </details>
    </div>
  );
}

export function WorkspaceRetention() {
  const [days, setDays] = useState("keep");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<UiError | string>("");
  const [notice, setNotice] = useState("");
  async function perform(work: () => Promise<void>) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await work();
    } catch (err) {
      setError(projectError(err, "save session storage settings"));
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    void perform(async () => {
      const result = await workspaceRequest<{ days: number | null }>(
        "retention",
      );
      setDays(result.days === null ? "keep" : String(result.days));
    });
  }, []);
  return (
    <form
      className="workspace-form"
      onSubmit={(event) => {
        event.preventDefault();
        void perform(async () => {
          await workspaceRequest("saveRetention", {
            days: days === "keep" ? null : Number(days),
          });
          setNotice("Session retention saved.");
        });
      }}
    >
      <label>
        Shared Codex session retention
        <select
          value={days}
          disabled={busy}
          onChange={(event) => setDays(event.target.value)}
        >
          <option value="keep">Keep until removed</option>
          {[30, 90, 365].map((day) => (
            <option key={day} value={day}>
              {day} days
            </option>
          ))}
        </select>
      </label>
      <p>
        Expired session exports disappear from run details. A project
        administrator can remove the stored exports.
      </p>
      <div className="live-heading-actions">
        <Button type="submit" disabled={busy}>
          Save retention
        </Button>
        <Button
          disabled={busy || days === "keep"}
          onClick={() =>
            void perform(async () => {
              const result = await workspaceRequest<{ count: number }>(
                "removeExpiredSessions",
              );
              setNotice(
                "Removed " + result.count + " expired session exports.",
              );
            })
          }
        >
          Remove expired session exports
        </Button>
      </div>
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert"><ErrorNotice error={error} /></p>}
    </form>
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
  return (
    <details>
      <summary>Find an approved project decision</summary>
      <form
        className="workspace-form"
        onSubmit={async (event) => {
          event.preventDefault();
          setBusy(true);
          setError("");
          setHits(undefined);
          setSelected(undefined);
          try {
            setHits(
              (
                await workspaceRequest<{ hits: Hit[] }>(
                  sourceProject.trim()
                    ? "searchOtherDecisions"
                    : "searchApprovals",
                  {
                    query,
                    sourceProject: sourceProject.trim().toUpperCase(),
                  },
                )
              ).hits,
            );
          } catch (err) {
            setError(projectError(err, "search for decisions"));
          } finally {
            setBusy(false);
          }
        }}
      >
        <label>
          Source project key (optional)
          <input
            value={sourceProject}
            disabled={busy}
            placeholder="This project"
            onChange={(event) => setSourceProject(event.target.value)}
          />
        </label>
        <label>
          Words from the reviewer’s reason
          <input
            value={query}
            disabled={busy}
            maxLength={200}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <Button type="submit" disabled={busy || !query.trim()}>
          Search approvals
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
