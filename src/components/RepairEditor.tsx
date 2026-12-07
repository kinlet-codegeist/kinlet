import { ArrowLeft, ArrowRight } from "lucide-react";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { normalizeQuote, sentences } from "../domain/plan-diff";
import {
  sourceKey,
  type Branch,
  type Citation,
  type Coverage,
  type DraftChange,
  type Observation,
  type RepairEvidence,
  type SourceVersion,
} from "../domain/workspace";
import { plainText } from "../platform/atlassian-text";
import { editablePriorities } from "../platform/jira-checkpoints";
import { useWorkspaceAccess } from "../platform/workspace-context";
import { ErrorNotice, projectError, type UiError } from "./ErrorNotice";
import {
  Feedback,
  fieldLabel,
  nativeRecordUrl,
  NativeRecordLink,
  projectDate,
  recordLink,
  sourceLabel,
} from "./ProjectUI";
import { Button, PageTitle } from "./ui";

type SourceComparison = { saved: Observation; current: Observation };

type RepairAttempt = {
  signature: string;
  saveId: string;
  proposalId: string;
  expectedRevision: number;
  savedRevision?: number;
};

function versionLabel(version: string) {
  return /^\d+$/.test(version) ? "v" + version : projectDate(version);
}

function uniqueQuotes(version: SourceVersion) {
  const passages = [...sentences(plainText(version.body)), version.title];
  const groups = new Map<string, string | null>();
  for (const text of passages) {
    const normalized = normalizeQuote(text);
    if (normalized)
      groups.set(normalized, groups.has(normalized) ? null : text);
  }
  return [...groups.values()].filter(
    (text): text is string => text !== null && text.length <= 600,
  );
}

export function RepairEditor({
  branch,
  checkpointId,
  coverage,
  target,
  targetError,
  previous,
  evidence,
  direct,
  onSubmit,
  onReload,
  onBack,
}: {
  branch: Branch & { repair: NonNullable<Branch["repair"]> };
  checkpointId: string;
  coverage: Coverage;
  target?: SourceComparison;
  targetError?: UiError | string;
  previous?: DraftChange;
  evidence?: RepairEvidence;
  direct: boolean;
  onSubmit: (id: string) => Promise<void>;
  onReload: () => Promise<void>;
  onBack?: () => void;
}) {
  const { request, example } = useWorkspaceAccess();
  const repair = branch.repair;
  const field = fieldLabel(repair.field, repair.source.kind).toLowerCase();
  const fieldKey = repair.field === "priority" ? "priorityId" : repair.field;
  const savedCitations = previous?.citations?.[repair.field] ?? [];
  const savedQuote = savedCitations.find(({ required }) => required);
  const readable = coverage.sources.filter(
    ({ status }) => status === "captured",
  );
  const fallback = readable.find(
    ({ source }) => sourceKey(source) !== sourceKey(repair.source),
  );
  const [sourceId, setSourceId] = useState(() => {
    const source =
      savedQuote?.source ??
      evidence?.source ??
      fallback?.source ??
      readable[0]?.source;
    return source ? sourceKey(source) : "";
  });
  const [quote, setQuote] = useState(
    savedQuote?.quote ?? evidence?.suggestedQuote ?? "",
  );
  const [wording, setWording] = useState(previous?.[fieldKey] ?? "");
  const [comparison, setComparison] = useState<SourceComparison>();
  const [sourceError, setSourceError] = useState<UiError>();
  const [priorities, setPriorities] =
    useState<Awaited<ReturnType<typeof editablePriorities>>>();
  const [error, setError] = useState<UiError>();
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const inFlight = useRef(false);
  const revision = useRef(branch.revision);
  const attempt = useRef<RepairAttempt | undefined>(undefined);
  const radioName = useId();
  const selectedSource = readable.find(
    ({ source }) => sourceKey(source) === sourceId,
  )?.source;
  const targetVersion =
    target?.saved.status === "captured" ? target.saved.version : undefined;
  const targetLabel =
    targetVersion &&
    (targetVersion.source.kind === "jira"
      ? targetVersion.key
      : targetVersion.title);
  const saved =
    comparison?.saved.status === "captured"
      ? comparison.saved.version
      : undefined;
  const version = saved && versionLabel(saved.version);
  const sameVersion =
    saved &&
    comparison?.current.status === "captured" &&
    comparison.current.version.version === saved.version;
  const evidenceTitle =
    !example && saved && nativeRecordUrl(saved.source, saved.key);
  const suggested =
    evidence?.source && sourceKey(evidence.source) === sourceId
      ? evidence.suggestedQuote
      : undefined;
  const candidates = saved ? uniqueQuotes(saved) : [];
  const matchingQuote = candidates.find(
    (candidate) => normalizeQuote(candidate) === normalizeQuote(quote),
  );
  const bodyQuotes = candidates.filter((text) => text !== saved?.title);
  const options = (bodyQuotes.length ? bodyQuotes : candidates).slice(0, 5);
  for (const extra of [suggested, matchingQuote]) {
    if (extra && candidates.includes(extra) && !options.includes(extra))
      options.push(extra);
  }

  useEffect(() => {
    let active = true;
    setComparison(undefined);
    setSourceError(undefined);
    if (!selectedSource) return;
    void request<SourceComparison>("compare", {
      baseId: checkpointId,
      source: selectedSource,
    }).then(
      (result) => {
        if (active) setComparison(result);
      },
      (reason) => {
        if (active)
          setSourceError(projectError(reason, "open the requirement"));
      },
    );
    return () => {
      active = false;
    };
  }, [checkpointId, sourceId, reload]);

  useEffect(() => {
    if (example || repair.field !== "priority" || !targetVersion) return;
    let active = true;
    void editablePriorities(targetVersion.key).then(
      (options) => {
        if (active) setPriorities(options);
      },
      (reason) => {
        if (active) setError(projectError(reason, "load the Jira priorities"));
      },
    );
    return () => {
      active = false;
    };
  }, [example, repair.field, targetVersion?.key, reload]);

  async function send(event: FormEvent) {
    event.preventDefault();
    if (
      inFlight.current ||
      !targetVersion ||
      !previous ||
      !saved ||
      !matchingQuote ||
      (repair.field === "title" && !wording.trim()) ||
      (repair.field === "priority" &&
        !priorities?.some(({ id }) => id === wording))
    )
      return;
    inFlight.current = true;
    setBusy(true);
    setError(undefined);
    const citation: Citation = {
      source: saved.source,
      quote: matchingQuote,
      required: true,
    };
    // Preserve extra saved citations when the reviewer keeps the existing quote.
    const keepCitations =
      savedQuote &&
      sourceKey(savedQuote.source) === sourceKey(citation.source) &&
      normalizeQuote(savedQuote.quote) === normalizeQuote(citation.quote);
    const change: DraftChange = {
      source: repair.source,
      [fieldKey]: wording,
      citations: {
        [repair.field]: keepCitations ? savedCitations : [citation],
      },
      ...(keepCitations &&
        previous.disputed?.includes(repair.field) && {
          disputed: [repair.field],
        }),
    };
    const signature = JSON.stringify(change);
    if (attempt.current?.signature !== signature) {
      attempt.current = {
        signature,
        expectedRevision: revision.current,
        saveId: crypto.randomUUID(),
        proposalId: crypto.randomUUID(),
      };
    }
    const operation = attempt.current;
    try {
      if (operation.savedRevision === undefined) {
        const savedDraft = await request<{ revision: number }>("saveDraft", {
          branchId: branch.id,
          expectedRevision: operation.expectedRevision,
          requestId: operation.saveId,
          change,
        });
        operation.savedRevision = savedDraft.revision;
        revision.current = savedDraft.revision;
      }
      const name =
        targetLabel && repair.source.kind === "jira"
          ? "Fix: " + field + " for " + targetLabel
          : "Fix: " + field + (targetLabel ? " for " + targetLabel : "");
      const result = await request<{ id: string }>("submitProposal", {
        branchId: branch.id,
        expectedRevision: operation.savedRevision,
        requestId: operation.proposalId,
        name: name.slice(0, 100),
      });
      await onSubmit(result.id);
    } catch (reason) {
      setError(projectError(reason, "send this fix for review"));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  const agentUrl = recordLink("branch", branch.id) + "&action=agent";
  const inaccessible = !previous || (target && !targetVersion);
  return (
    <>
      {direct && (
        <Link
          className="text-link kx-back"
          to={
            example
              ? "/jira?example=guided"
              : recordLink("proposal", repair.proposalId)
          }
          onClick={
            onBack
              ? (event) => {
                  event.preventDefault();
                  onBack();
                }
              : undefined
          }
        >
          <ArrowLeft size={16} aria-hidden="true" /> Back to review
        </Link>
      )}
      <PageTitle
        title={"Fix " + field + (targetLabel ? " · " + targetLabel : "")}
        description={
          "The rule this " + field + " was based on changed. Pick the rule it should follow now, then write the new " + field + "."
        }
      />
      {inaccessible ? (
        <Feedback kind="error">
          Restore access to the task and its requirements, then reopen the
          fix.
        </Feedback>
      ) : targetError ? (
        <Feedback kind="error">
          <ErrorNotice error={typeof targetError === "string" ? targetError : { ...targetError, message: targetError.message.replace(/ Try again\.$/, "") }} />{" "}
          <button
            type="button"
            className="text-link"
            onClick={() =>
              void onReload().catch((reason) =>
                setError(projectError(reason, "reload the saved fix")),
              )
            }
          >
            Try again
          </button>
          {error && <ErrorNotice error={error} />}
        </Feedback>
      ) : !targetVersion ? (
        <Feedback kind="loading">Opening the edit…</Feedback>
      ) : (
        <form
          className="workspace-form kx-repair-form"
          onSubmit={(event) => void send(event)}
        >
          <fieldset
            className="card padded-card kx-repair-rules"
            disabled={busy}
          >
            <legend>
              <span aria-hidden="true">1</span>
              Pick the rule this {field} should follow
            </legend>
            {!saved && selectedSource && !comparison && !sourceError && (
              <Feedback kind="loading">Opening the requirement…</Feedback>
            )}
            {sourceError && (
              <Feedback kind="error">
                <ErrorNotice error={{ ...sourceError, message: sourceError.message.replace(/ Try again\.$/, "") }} />{" "}
                <button
                  type="button"
                  className="text-link"
                  onClick={() => setReload((count) => count + 1)}
                >
                  Try again
                </button>
              </Feedback>
            )}
            {comparison && !saved && (
              <p>
                The saved wording is unavailable. Choose another task or page
                below.
              </p>
            )}
            {saved && (
              <>
                <p className="kx-meta">
                  {evidenceTitle ? (
                    <NativeRecordLink
                      className="text-link"
                      href={evidenceTitle}
                    >
                      {saved.title}
                    </NativeRecordLink>
                  ) : (
                    saved.title
                  )}
                  <span>
                    {sameVersion
                      ? "Current " +
                        (saved.source.kind === "jira" ? "task" : "page")
                      : "Saved for this fix"}{" "}
                    · {version}
                  </span>
                </p>
                {comparison?.current.status === "captured" && !sameVersion && (
                  <p className="kx-repair-note">
                    This requirement changed again. Kinlet will recheck the quote
                    before approval.
                  </p>
                )}
                {comparison?.current.status !== "captured" && (
                  <p className="kx-repair-note">
                    The current version could not be checked.
                  </p>
                )}
                <div className="kx-repair-options">
                  {options.map((text) => (
                    <label key={text}>
                      <input
                        type="radio"
                        name={radioName}
                        checked={matchingQuote === text}
                        onChange={() => setQuote(text)}
                      />
                      <span>{text}</span>
                      {text === suggested && version && (
                        <span className="kx-repair-change">
                          Changed in {version}
                        </span>
                      )}
                    </label>
                  ))}
                </div>
              </>
            )}
            <details className="kx-disclosure kx-repair-other">
              <summary>Quote something else…</summary>
              <label>
                Task or page
                <select
                  value={sourceId}
                  onChange={(event) => {
                    setSourceId(event.target.value);
                    setQuote("");
                  }}
                >
                  <option value="">Choose a task or page</option>
                  {readable.map(({ source, label }) => (
                    <option key={sourceKey(source)} value={sourceKey(source)}>
                      {sourceLabel(source, label)}
                    </option>
                  ))}
                </select>
              </label>
              {saved && (
                <>
                  <details className="kx-disclosure">
                    <summary>Read the saved wording</summary>
                    <p className="plan-wording">
                      {plainText(saved.body) || saved.title}
                    </p>
                  </details>
                  <label>
                    Quote a sentence exactly as it appears
                    <textarea
                      rows={2}
                      maxLength={600}
                      value={quote}
                      onChange={(event) => setQuote(event.target.value)}
                    />
                  </label>
                  {!!quote.trim() && !matchingQuote && (
                    <p role="status">
                      Choose wording that appears once in the saved version.
                    </p>
                  )}
                </>
              )}
            </details>
          </fieldset>

          <fieldset
            className="card padded-card kx-repair-writing"
            disabled={busy}
          >
            <legend>
              <span aria-hidden="true">2</span>
              {repair.field === "priority"
                ? "Choose the new priority"
                : "Write the new " + field}
            </legend>
            {repair.field === "title" ? (
              <input
                aria-label={"New " + field}
                required
                maxLength={255}
                value={wording}
                onChange={(event) => setWording(event.target.value)}
              />
            ) : repair.field === "priority" ? (
              <select
                aria-label="New priority"
                required
                value={wording}
                onChange={(event) => setWording(event.target.value)}
              >
                <option value="">Choose a priority</option>
                {priorities?.map(({ id, name }) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
            ) : (
              <textarea
                aria-label={"New " + field}
                rows={5}
                value={wording}
                onChange={(event) => setWording(event.target.value)}
              />
            )}
            {priorities?.length === 0 && (
              <p>Jira has no editable priority options for this task.</p>
            )}
          </fieldset>
          {error && (
            <Feedback kind="error">
              <ErrorNotice error={error} />{" "}
              <button
                type="button"
                className="text-link"
                onClick={() => {
                  setError(undefined);
                  void onReload().catch((reason) =>
                    setError(projectError(reason, "reload the saved fix")),
                  );
                  setReload((count) => count + 1);
                }}
              >
                Reload saved fix
              </button>
            </Feedback>
          )}
          <div className="kx-repair-actions">
            {!example && (
              <Link className="text-link" to={agentUrl}>
                Let an agent fix it instead{" "}
                <ArrowRight size={16} aria-hidden="true" />
              </Link>
            )}
            <Button
              type="submit"
              variant="primary"
              disabledReason={busy ? undefined : !matchingQuote ? "Choose a matching quote." : "Complete the edit."}
              disabled={
                busy ||
                !matchingQuote ||
                (repair.field === "title" && !wording.trim()) ||
                (repair.field === "priority" &&
                  !priorities?.some(({ id }) => id === wording))
              }
            >
              {busy ? "Sending for review…" : "Send for review"}
            </Button>
          </div>
        </form>
      )}
    </>
  );
}
