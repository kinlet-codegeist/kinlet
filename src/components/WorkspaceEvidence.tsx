import { ErrorNotice, projectError, type UiError } from "./ErrorNotice";
import { useEffect, useState } from "react";
import { Ellipsis } from "lucide-react";
import { WorkspaceDraftHistory, type SavedDraftDate } from "./WorkspaceDraftHistory";
import { Link } from "react-router-dom";
import {
  reviewFields,
  sourceKey,
  type BitbucketEvidence,
  type Branch,
  type Citation,
  type CitationReview,
  type Coverage,
  type DraftChange,
  type Observation,
  type RepairEvidence,
  type SourceVersion,
  type ReviewField,
  type ReviewTemplate,
  type SourceRef,
} from "../domain/workspace";
import { sentences } from "../domain/plan-diff";
import { plainText } from "../platform/atlassian-text";
import { runtime } from "../platform/runtime";
import { workspaceRequest } from "../platform/workspace";
import { useWorkspaceAccess } from "../platform/workspace-context";
import { Button } from "./ui";
import {
  Feedback,
  NativeRecordLink,
  nativeRecordUrl,
  projectDate,
  sourceLabel,
} from "./ProjectUI";

const fieldLabels = {
  title: "Title",
  body: "Description or page content",
  priority: "Priority",
};
const citationLabels = {
  current: "Quote still matches",
  changed: "Quote changed",
  ambiguous: "More than one match",
  unavailable: "Source unavailable",
};

function sourceUrl(source: SourceRef) {
  if (!runtime.siteUrl) return undefined;
  return new URL(
    source.kind === "jira"
      ? /^\d+$/.test(source.id)
        ? "/secure/ViewIssue.jspa?id=" + source.id
        : "/browse/" + encodeURIComponent(source.id)
      : "/wiki/pages/viewpage.action?pageId=" + encodeURIComponent(source.id),
    runtime.siteUrl,
  ).href;
}

export function CitationList({ citations }: { citations: CitationReview[] }) {
  return (
    <ul className="workspace-records">
      {citations.map((cite, index) => {
        const url = cite.source && nativeRecordUrl(cite.source, cite.taskKey);
        return (
          <li key={index}>
            <strong>
              {cite.required ? "Required" : "Context"} ·{" "}
              {citationLabels[cite.status]}
            </strong>
            {url ? (
              <NativeRecordLink href={url}>{cite.label}</NativeRecordLink>
            ) : (
              cite.label
            )}
            {cite.version && (
              <small>
                Saved {cite.savedVersion ?? "version"} · Current {cite.version}
              </small>
            )}
            {cite.quote && (
              <blockquote className="decision-quote">{cite.quote}</blockquote>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function CitationEditor({
  checkpointId,
  coverage,
  citations,
  onChange,
  disputed,
  onDispute,
  onlyField,
  repairEvidence,
  expanded,
}: {
  checkpointId: string;
  coverage: Coverage;
  citations: NonNullable<DraftChange["citations"]>;
  onChange: (next: NonNullable<DraftChange["citations"]>) => void;
  disputed: ReviewField[];
  onDispute: (next: ReviewField[]) => void;
  onlyField?: ReviewField;
  repairEvidence?: RepairEvidence;
  expanded?: boolean;
}) {
  const [selectedField, setField] = useState<ReviewField>("body");
  const field = onlyField ?? selectedField;
  const [selectedSource, setSource] = useState<string>();
  const [quote, setQuote] = useState("");
  const [required, setRequired] = useState(true);
  const [previewState, setPreviewState] = useState<"loading" | "unavailable">();
  const [passagePreview, setPassagePreview] = useState<{
    title: string;
    text: string;
    version: string;
    newer?: SourceVersion;
  }>();
  const items = citations[field] ?? [];
  const readable = coverage.sources.filter((item) => item.status === "captured");
  const suggested = repairEvidence && sourceKey(repairEvidence.source);
  const selected = selectedSource ?? suggested;
  const from = readable.find((item) => sourceKey(item.source) === selected)
    ?.source;
  const source = from ? sourceKey(from) : "";
  const earlierQuotes =
    source === suggested ? repairEvidence?.earlierQuotes : undefined;
  useEffect(() => {
    let active = true;
    setPassagePreview(undefined);
    setPreviewState(from ? "loading" : undefined);
    if (from)
      void workspaceRequest<{ saved: Observation; current: Observation }>(
        "compare",
        { baseId: checkpointId, source: from },
      ).then(
        ({ saved, current }) => {
          if (!active) return;
          if (saved.status === "captured") {
            setPassagePreview({
              title: saved.version.title,
              text: plainText(saved.version.body),
              version: saved.version.version,
              ...(onlyField &&
                current.status === "captured" &&
                current.version.version !== saved.version.version && {
                  newer: current.version,
                }),
            });
            setPreviewState(undefined);
          } else {
            setPreviewState("unavailable");
          }
        },
        () => {
          if (active) setPreviewState("unavailable");
        },
      );
    return () => {
      active = false;
    };
  }, [checkpointId, from, onlyField]);
  function update(next: Citation[]) {
    onChange({ ...citations, [field]: next });
    if (next.length < 2) onDispute(disputed.filter((value) => value !== field));
  }
  const excerpts = passagePreview
    ? [
        ...new Set(
          sentences(passagePreview.text).filter((line) => line.length <= 600),
        ),
      ].slice(0, 5)
    : [];
  return (
    <details
      className="kx-disclosure kx-evidence-editor"
      open={expanded || undefined}
    >
      <summary>
        {expanded ? "Replacement requirement" : "Supporting requirements"}
      </summary>
      <p>
        {onlyField
          ? "A quote from an updated requirement is required."
          : "Attach an exact quote from a saved task or page."}
      </p>
      {!onlyField && (
        <label>
          Draft field
          <select
            value={field}
            onChange={(event) => setField(event.target.value as ReviewField)}
          >
            {reviewFields.map((value) => (
              <option key={value} value={value}>
                {fieldLabels[value]}
              </option>
            ))}
          </select>
        </label>
      )}
      {items.map((item, index) => {
        const saved = coverage.sources.find(
          (entry) => sourceKey(entry.source) === sourceKey(item.source),
        );
        return (
          <div className="workspace-choice" key={index}>
            <p>
              {saved ? sourceLabel(saved.source, saved.label) : "Saved version"}
            </p>
            <blockquote className="decision-quote">{item.quote}</blockquote>
            {onlyField ? (
              !item.required && (
                <Button
                  size="small"
                  onClick={() =>
                    update(
                      items.map((value, i) =>
                        i === index ? { ...value, required: true } : value,
                      ),
                    )
                  }
                >
                  Require this quote
                </Button>
              )
            ) : (
              <label className="workspace-checkbox kx-check">
                <input
                  type="checkbox"
                  checked={item.required}
                  onChange={(event) => {
                    const checked = event.target.checked;
                    update(
                      items.map((value, i) =>
                        i === index ? { ...value, required: checked } : value,
                      ),
                    );
                  }}
                />
                Required for approval
              </label>
            )}
            <Button
              size="small"
              onClick={() => update(items.filter((_, i) => i !== index))}
            >
              Remove evidence
            </Button>
          </div>
        );
      })}
      {items.length >= 2 && (
        <label className="workspace-checkbox kx-check">
          <input
            type="checkbox"
            checked={disputed.includes(field)}
            onChange={(event) =>
              onDispute(
                event.target.checked
                  ? [...disputed, field]
                  : disputed.filter((value) => value !== field),
              )
            }
          />
          These requirements disagree
        </label>
      )}
      {items.length < 3 && (
        <>
          <label>
            Quote from
            <select
              value={source}
              onChange={(event) => {
                const value = event.target.value;
                if (value === source) return;
                setSource(value);
                setPassagePreview(undefined);
                setQuote("");
              }}
            >
              <option value="">Choose a saved task or page</option>
              {(["jira", "confluence"] as const).map((kind) => {
                const records = readable.filter(
                  (item) => item.source.kind === kind,
                );
                return (
                  records.length > 0 && (
                    <optgroup
                      key={kind}
                      label={
                        kind === "jira" ? "Jira tasks" : "Confluence pages"
                      }
                    >
                      {records.map((item) => (
                        <option
                          key={sourceKey(item.source)}
                          value={sourceKey(item.source)}
                        >
                          {sourceLabel(item.source, item.label)}
                        </option>
                      ))}
                    </optgroup>
                  )
                );
              })}
            </select>
          </label>
          {previewState === "loading" && (
            <Feedback kind="loading">Opening the saved version…</Feedback>
          )}
          {previewState === "unavailable" && (
            <Feedback>
              The saved version is unavailable. Choose another task or page.
            </Feedback>
          )}
          {passagePreview && (
            <details
              className="kx-disclosure"
              open={onlyField ? true : undefined}
            >
              <summary>
                {onlyField
                ? "Read requirement for this repair"
                : "Read saved version"}
              </summary>
              <div className="kx-evidence-passages">
                <div
                  className={
                    earlierQuotes?.length ? "proposal-passages" : undefined
                  }
                >
                  {!!earlierQuotes?.length && (
                    <section>
                      <h4>Earlier requirement</h4>
                      {earlierQuotes.map(({ quote, version }, index) => (
                        <blockquote className="decision-quote" key={index}>
                          {version && <small>v{version}</small>}
                          <p>{quote}</p>
                        </blockquote>
                      ))}
                    </section>
                  )}
                  <section>
                    {onlyField && (
                      <h4>
                        {passagePreview.newer
                          ? "Saved requirement"
                          : "Requirement for this repair"}{" "}
                        · v{passagePreview.version}
                      </h4>
                    )}
                    <strong>{passagePreview.title}</strong>
                    <p className="plan-wording">
                      {passagePreview.text || "This version has no body text."}
                    </p>
                  </section>
                </div>
                {passagePreview.newer && (
                  <details className="kx-disclosure">
                    <summary>
                      Read current version · v{passagePreview.newer.version}
                    </summary>
                    <p className="plan-wording">
                      {plainText(passagePreview.newer.body) ||
                        passagePreview.newer.title}
                    </p>
                    <p>Choose a quote from the version saved for this repair.</p>
                  </details>
                )}
                <div className="kx-actions">
                  {passagePreview.title.length <= 600 && (
                    <Button
                      size="small"
                      onClick={() => setQuote(passagePreview.title)}
                    >
                      Use title
                    </Button>
                  )}
                  {excerpts.length === 1 && (
                    <Button size="small" onClick={() => setQuote(excerpts[0])}>
                      Use text
                    </Button>
                  )}
                </div>
                {excerpts.length > 1 && onlyField && (
                  <details
                    className="kx-disclosure"
                    open={!!earlierQuotes?.length || undefined}
                  >
                    <summary>Choose a passage</summary>
                    <ul className="kx-list">
                      {excerpts.map((excerpt) => (
                        <li key={excerpt}>
                          <span className="kx-row-body">{excerpt}</span>
                          <Button
                            size="small"
                            aria-label={"Quote: " + excerpt}
                            onClick={() => setQuote(excerpt)}
                          >
                            Quote
                          </Button>
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </div>
            </details>
          )}
          <label>
            Exact quote
            <textarea
              rows={2}
              maxLength={600}
              value={quote}
              onChange={(event) => setQuote(event.target.value)}
            />
          </label>
          {!onlyField && (
            <label className="workspace-checkbox kx-check">
              <input
                type="checkbox"
                checked={required}
                onChange={(event) => setRequired(event.target.checked)}
              />
              Required for approval
            </label>
          )}
          <Button
            size="small"
            disabled={!from || !quote.trim()}
            onClick={() => {
              if (!from) return;
              update([
                ...items,
                {
                  source: from,
                  quote: quote.trim(),
                  required: onlyField ? true : required,
                },
              ]);
              setQuote("");
            }}
          >
            Add quote
          </Button>
        </>
      )}
    </details>
  );
}

export function TemplateSettings({
  templates,
  onSaved,
  canManage = true,
  embedded = false,
}: {
  templates: ReviewTemplate[];
  onSaved: (item: ReviewTemplate) => void;
  canManage?: boolean;
  embedded?: boolean;
}) {
  const [editing, setEditing] = useState<ReviewTemplate>();
  const [status, setStatus] = useState("");
  const [error, setError] = useState<UiError | string>("");
  const [busy, setBusy] = useState(false);
  const content = (
    <>
      <form
        className="workspace-form"
        onSubmit={async (event) => {
          event.preventDefault();
          if (!editing || !canManage) return;
          setBusy(true);
          setError("");
          setStatus("");
          try {
            const saved = await workspaceRequest<ReviewTemplate>(
              "saveTemplate",
              editing,
            );
            setEditing(saved);
            onSaved(saved);
            setStatus("Template saved.");
          } catch (err) {
            setError(projectError(err, "load the review rules"));
          } finally {
            setBusy(false);
          }
        }}
      >
        <label>
          Template
          <select
            value={editing?.id ?? ""}
            disabled={busy}
            onChange={(event) => {
              setEditing(templates.find(({ id }) => id === event.target.value));
              setStatus("");
              setError("");
            }}
          >
            <option value="">Choose a template</option>
            {templates.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
        {embedded && (
          <p>
            {editing?.evidenceFor.length
              ? "Agents must quote a requirement for " +
                new Intl.ListFormat(undefined, { style: "long", type: "conjunction" }).format(
                  editing.evidenceFor.map((field) => fieldLabels[field].toLocaleLowerCase()),
                ) + " edits."
              : "Agents choose what to quote."}{" "}
            {editing?.approval === "admins"
              ? "Project and Jira admins who can edit the record can approve."
              : "Any project editor can approve."}
          </p>
        )}
        {editing && (
          <fieldset disabled={!canManage} className="workspace-form kx-settings-fields">
            <label>
              Name
              <input
                maxLength={100}
                value={editing.name}
                required
                onChange={(event) =>
                  setEditing({ ...editing, name: event.target.value })
                }
              />
            </label>
            <label>
              Starting instructions
              <textarea
                rows={3}
                maxLength={2000}
                value={editing.instructions}
                onChange={(event) =>
                  setEditing({ ...editing, instructions: event.target.value })
                }
              />
            </label>
            <fieldset>
              <legend>Fields that require a citation</legend>
              {reviewFields.map((field) => (
                <label className="workspace-checkbox" key={field}>
                  <input
                    type="checkbox"
                    checked={editing.evidenceFor.includes(field)}
                    onChange={(event) =>
                      setEditing({
                        ...editing,
                        evidenceFor: event.target.checked
                          ? [...editing.evidenceFor, field]
                          : editing.evidenceFor.filter(
                              (value) => value !== field,
                            ),
                      })
                    }
                  />
                  {fieldLabels[field]}
                </label>
              ))}
            </fieldset>
            <label>
              Who can approve
              <select
                value={editing.approval}
                onChange={(event) =>
                  setEditing({
                    ...editing,
                    approval:
                      event.target.value === "admins" ? "admins" : "editors",
                  })
                }
              >
                <option value="editors">Users who can edit the record</option>
                <option value="admins">
                  Project and Jira admins who can edit the record
                </option>
              </select>
            </label>
            {canManage && (
              <Button type="submit" disabled={busy || !editing.name.trim()}>
                Save template
              </Button>
            )}
          </fieldset>
        )}
      </form>
      {error && <p role="alert"><ErrorNotice error={error} /></p>}
      {status && <p role="status">{status}</p>}
    </>
  );
  return embedded ? content : (
    <details className="card padded-card workspace-card">
      <summary>Review templates</summary>
      {content}
    </details>
  );
}

export function CrossProjectImpact({ inline = false }: { inline?: boolean } = {}) {
  const [ticket, setTicket] = useState("");
  const [items, setItems] =
    useState<
      Array<{ key: string; title: string; relation: string; status?: string }>
    >();
  const [error, setError] = useState<UiError | string>("");
  const [busy, setBusy] = useState(false);
  const content = (
    <>
      <form
        className={inline ? "kx-setting-control kx-linked-task-form" : "workspace-form"}
        onSubmit={async (event) => {
          event.preventDefault();
          setBusy(true);
          setError("");
          setItems(undefined);
          try {
            setItems(
              await workspaceRequest("crossProjectImpact", {
                ticket: ticket.trim().toUpperCase(),
              }),
            );
          } catch (err) {
            setError(
              projectError(err, "find linked tasks"),
            );
          } finally {
            setBusy(false);
          }
        }}
      >
        <label>
          {!inline && "Jira task"}
          <input
            required
            aria-label={inline ? "Jira task" : undefined}
            placeholder={inline ? "NOVA-6" : undefined}
            value={ticket}
            onChange={(event) => setTicket(event.target.value)}
          />
        </label>
        <Button type="submit" disabled={busy || !ticket.trim()}>
          {inline ? "Find" : "Find linked tasks"}
        </Button>
      </form>
      {error && <p className={inline ? "kx-setting-result" : undefined} role="alert"><ErrorNotice error={error} /></p>}
      {items?.length === 0 && (
        <p className={inline ? "kx-setting-result" : undefined}>No visible linked tasks in other projects.</p>
      )}
      {!!items?.length && (
        <ul className={inline ? "workspace-records kx-setting-result" : "workspace-records"}>
          {items.map((item) => (
            <li key={item.key}>
              <a
                href={sourceUrl({ kind: "jira", id: item.key })}
                target="_blank"
                rel="noreferrer"
              >
                {item.key} · {item.title}
              </a>{" "}
              <small>
                {item.relation} {item.status}
              </small>
            </li>
          ))}
        </ul>
      )}
    </>
  );
  return inline ? (
    <div className="kx-setting-row">
      <div>
        <strong>Linked tasks in other projects</strong>
        <p>Find tasks in other projects that link to a task here.</p>
      </div>
      {content}
    </div>
  ) : (
    <details className="card padded-card workspace-card">
      <summary>Linked work in other projects</summary>
      {content}
    </details>
  );
}

type ReusedDecision = {
  name: string;
  reason: string;
  publicationId: string;
  approvedAt: string;
  checks: Array<{
    source: SourceRef;
    fields: ReviewField[];
    wording?: string;
    status: string;
  }>;
};

export function BranchReferences({
  branch,
  canManage,
  compact = false,
}: {
  branch: Branch;
  canManage: boolean;
  compact?: boolean;
}) {
  const [origin, setOrigin] = useState<ReusedDecision | null>();
  const [bitbucket, setBitbucket] = useState<BitbucketEvidence | null>();
  const [file, setFile] = useState<File>();
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState<UiError | string>("");
  const [busy, setBusy] = useState(false);
  return (
    <details
      className={compact ? "kx-review-more kx-repair-more" : undefined}
      onToggle={(event) => {
        if (!event.currentTarget.open || bitbucket !== undefined) return;
        void Promise.all([
          workspaceRequest<BitbucketEvidence | null>("branchBitbucket", {
            branchId: branch.id,
          }),
          branch.origin
            ? workspaceRequest<ReusedDecision | null>("branchOrigin", {
                branchId: branch.id,
              })
            : Promise.resolve(null),
        ]).then(
          ([code, prior]) => {
            setBitbucket((current) => current ?? (code?.commit ? code : null));
            setOrigin(prior?.publicationId ? prior : null);
          },
          (err) =>
            setError(
              projectError(err, "load references"),
            ),
        );
      }}
    >
      <summary
        aria-label={compact ? "More actions" : undefined}
        title={compact ? "More actions" : undefined}
      >
        {compact ? <Ellipsis size={18} aria-hidden="true" /> : "Decision and pull request references"}
      </summary>
      <div>
      {compact && <h3>Link a pull request or decision</h3>}
      {branch.origin && origin === null && (
        <p>The original decision is unavailable.</p>
      )}
      {origin && (
        <details>
          <summary>
            Open original receipt
          </summary>
          <h3>{origin.name}</h3>
          <p>{origin.reason}</p>
          <time dateTime={origin.approvedAt}>
            {projectDate(origin.approvedAt)}
          </time>
          <ul>
            {origin.checks.map((entry, index) => (
              <li key={index}>
                <a
                  href={sourceUrl(entry.source)}
                  target="_blank"
                  rel="noreferrer"
                >
                  Open original source
                </a>
                {entry.wording && <p>{entry.wording}</p>}
              </li>
            ))}
          </ul>
        </details>
      )}
      {bitbucket && (
        <section>
          <h3>Linked pull request</h3>
          <a href={bitbucket.url} target="_blank" rel="noreferrer">
            Open pull request
          </a>
          <p>
            Commit {bitbucket.commit.slice(0, 12)} · Captured{" "}
            {projectDate(bitbucket.observedAt)}
          </p>
          {bitbucket.statuses.length ? (
            <ul>
              {bitbucket.statuses.map(({ key, state }) => (
                <li key={key}>
                  {key} · {state}
                </li>
              ))}
            </ul>
          ) : (
            <p>No build status captured.</p>
          )}
        </section>
      )}
      {canManage && (
        <form
          className="workspace-form"
          onSubmit={async (event) => {
            event.preventDefault();
            if (!file || !confirmed || file.size > 16_384) return;
            setBusy(true);
            setError("");
            try {
              setBitbucket(
                await workspaceRequest("importBitbucket", {
                  branchId: branch.id,
                  evidence: JSON.parse(await file.text()),
                  publicConfirmed: confirmed,
                }),
              );
            } catch (err) {
              setError(
                projectError(err, "attach the pull request details"),
              );
            } finally {
              setBusy(false);
            }
          }}
        >
          <label>
            Bitbucket details file
            <input
              type="file"
              accept=".json,application/json"
              onChange={(event) => setFile(event.target.files?.[0])}
            />
          </label>
          <label className="workspace-checkbox">
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(event) => setConfirmed(event.target.checked)}
            />{" "}
            I confirm this pull request and its captured statuses are public.
          </label>
          <Button
            type="submit"
            disabled={busy || !file || file.size > 16_384 || !confirmed}
          >
            Attach Bitbucket details
          </Button>
        </form>
      )}
      {error && <p role="alert"><ErrorNotice error={error} /></p>}
      </div>
    </details>
  );
}

type TimelineEntry = {
  at: string;
  title: string;
  detail?: string;
  id?: string;
  kind?: string;
  source?: SourceRef;
};
export function WorkspaceTimeline({
  proposalId,
  label = "Decision timeline",
}: {
  proposalId: string;
  label?: string;
}) {
  const { request, example } = useWorkspaceAccess();
  const [timeline, setTimeline] = useState<{
    entries: TimelineEntry[];
    repairDrafts?: Array<{ branchId: string; name: string; revisions: SavedDraftDate[] }>;
    unavailable?: boolean;
  }>();
  const [error, setError] = useState<UiError | string>("");
  return (
    <details
      onToggle={(event) => {
        if (event.currentTarget.open)
          void request<typeof timeline>("timeline", {
            proposalId,
          }).then(
            (value) => {
              setTimeline(value);
              setError("");
            },
            (err) =>
              setError(
                projectError(err, "load the timeline"),
              ),
          );
      }}
    >
      <summary>{label}</summary>
      {error && <p role="alert"><ErrorNotice error={error} /></p>}
      {timeline?.unavailable && (
        <p>Some tasks or pages in this activity are no longer available.</p>
      )}
      {!!timeline?.entries.length && (
        <ol>
          {timeline.entries.map((entry, i) => (
            <li key={i}>
              <time dateTime={entry.at}>{projectDate(entry.at)}</time>
              {" · "}
              {!example && entry.id ? (
                <Link
                  to={
                    "/jira?view=workspace&record=" +
                    entry.kind +
                    "&id=" +
                    entry.id
                  }
                >
                  {entry.title}
                </Link>
              ) : (
                entry.title
              )}
              {entry.detail && <p>{entry.detail}</p>}
              {!example && entry.source && (
                <a
                  href={sourceUrl(entry.source)}
                  target="_blank"
                  rel="noreferrer"
                >
                  Open native record
                </a>
              )}
            </li>
          ))}
        </ol>
      )}
      {!example && timeline?.repairDrafts?.map((draft) => (
        <WorkspaceDraftHistory
          key={draft.branchId}
          branchId={draft.branchId}
          revisions={draft.revisions}
          title={"Saved fixes · " + draft.name}
        />
      ))}
    </details>
  );
}
