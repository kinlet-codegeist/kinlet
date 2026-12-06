import { UserFacingError } from "../domain/workspace-errors";
import { ErrorNotice, projectError, type UiError } from "../components/ErrorNotice";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import {
  WorkspaceProposalReview,
  WorkspaceReceipt,
  WorkspaceRetention,
  WorkspaceDecisionSearch,
  WorkspaceSession,
} from "../components/WorkspaceWork";
import { FieldDifference } from "../components/CheckpointComparison";
import { Button, Notice, PageTitle } from "../components/ui";
import {
  Feedback,
  Status,
  countLabel,
  fieldLabel,
  projectDate,
  recordLink,
  sourceLabel,
} from "../components/ProjectUI";
import { LiveCheckoutDemo } from "../components/LiveCheckoutDemo";
import { DecisionRechecks } from "../components/DecisionRechecks";
import { DecisionFindings } from "../components/DecisionFindings";
import {
  BranchReferences,
  CitationEditor,
  CrossProjectImpact,
  TemplateSettings,
} from "../components/WorkspaceEvidence";
import type { DecisionFollowUps } from "../domain/decision-impact";
import {
  sourceKey,
  reviewFields,
  type Branch,
  type BranchRevision,
  type CheckpointSummary,
  type Coverage,
  type DraftChange,
  type Observation,
  type ProjectStateComparison,
  type RepairEvidence,
  type Scope,
  type SourceRef,
  type ReviewField,
  type ReviewTemplate,
} from "../domain/workspace";
import { plainText } from "../platform/atlassian-text";
import { parsePageId } from "../platform/confluence-plan";
import { downloadJson } from "../platform/download";
import { workspaceRequest } from "../platform/workspace";

type Workspace = {
  canManage: boolean;
  scope: Scope | null;
  checkpoints: CheckpointSummary[];
  branches: Branch[];
  proposals: Array<{ id: string; name: string; createdAt: string }>;
  runs: Array<{ id: string; createdAt: string }>;
  publications: Array<{ id: string; steps: string[] }>;
};
type Comparison = { saved: Observation; current: Observation };
type DiscoveredSources = {
  issues: Array<{ id: string; key: string; title: string }>;
  pages: Array<{ id: string; title: string }>;
  pageError: string;
  issuesTruncated: boolean;
  pagesTruncated: boolean;
  relationshipsIncomplete: boolean;
};
type DraftWorkspace = {
  branch: Branch;
  base: CheckpointSummary;
  changes: DraftChange[];
  revisions: Omit<BranchRevision, "changes">[];
  repairEvidence?: RepairEvidence;
};
const ids = (text: string) =>
  text
    .split(/[\s,]+/)
    .map((value) => value.trim())
    .filter(Boolean);

export function LiveWorkspace({
  deepLink,
  settingsOnly = false,
}: {
  settingsOnly?: boolean;
  deepLink?: { kind: string | null; id: string | null };
}) {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [workspace, setWorkspace] = useState<Workspace>();
  const [templates, setTemplates] = useState<ReviewTemplate[]>([]);
  const [error, setError] = useState<UiError | string>("");
  const [busy, setBusy] = useState("");
  const [issues, setIssues] = useState("");
  const [pages, setPages] = useState("");
  const [name, setName] = useState("");
  const [discovered, setDiscovered] = useState<DiscoveredSources>();
  const [selectedPages, setSelectedPages] = useState<string[]>([]);
  const initialCapture = useRef(crypto.randomUUID());
  const [opened, setOpened] = useState<
    | {
        id: string;
        kind: "checkpoint" | "branch" | "proposal" | "publication" | "session";
      }
    | undefined
  >(() => {
    const kind = deepLink?.kind,
      id = deepLink?.id;
    return id &&
      (kind === "proposal" ||
        kind === "publication" ||
        kind === "session" ||
        kind === "branch" ||
        kind === "checkpoint")
      ? { id, kind }
      : undefined;
  });
  const pendingCapture = useRef<{ name: string; id: string } | undefined>(
    undefined,
  );

  async function load() {
    const data = await workspaceRequest<Workspace>("load");
    if (
      deepLink?.kind === "checkpoint" &&
      deepLink.id &&
      !data.checkpoints.some((entry) => entry.id === deepLink.id)
    ) {
      const checkpoint = await workspaceRequest<CheckpointSummary>(
        "checkpointSummary",
        { checkpointId: deepLink.id },
      );
      data.checkpoints.push(checkpoint);
    }
    setIssues(
      data.scope?.sources
        .filter((s) => s.kind === "jira")
        .map((s) => s.id)
        .join(", ") ?? "",
    );
    setPages(
      data.scope?.sources
        .filter((s) => s.kind === "confluence")
        .map((s) => s.id)
        .join(", ") ?? "",
    );
    setWorkspace(data);
  }
  async function perform(label: string, work: () => Promise<unknown>) {
    setBusy(label);
    setError("");
    try {
      await work();
    } catch (err) {
      setError(projectError(err, "complete this step"));
    } finally {
      setBusy("");
    }
  }
  useEffect(() => {
    void perform("Loading workspace…", load);
    void workspaceRequest<ReviewTemplate[]>("templates").then(
      setTemplates,
      () => {},
    );
  }, []);

  async function saveScope(event: FormEvent) {
    event.preventDefault();
    await perform("Saving sources…", async () => {
      await workspaceRequest("saveScope", {
        issues: ids(issues).map((issue) => issue.toUpperCase()),
        pages: ids(pages).map(parsePageId),
        revision: workspace?.scope?.revision ?? 0,
      });
      await load();
    });
  }
  async function capture(event: FormEvent) {
    event.preventDefault();
    const label = name.trim();
    if (!label) return;
    if (pendingCapture.current?.name !== label)
      pendingCapture.current = { name: label, id: crypto.randomUUID() };
    const requestId = pendingCapture.current.id;
    await perform(
      "Reading selected Jira tasks and Confluence pages…",
      async () => {
        await workspaceRequest("capture", { requestId, name: label });
        pendingCapture.current = undefined;
        setName("");
        setOpened({ id: requestId, kind: "checkpoint" });
        await load();
      },
    );
  }

  const directBranch = deepLink?.kind === "branch" && !!deepLink.id;
  const branchEditor = opened?.kind === "branch" && (
    <BranchEditor
      key={opened.id}
      branchId={opened.id}
      templates={templates}
      canManage={workspace?.canManage ?? false}
      startWithAgent={searchParams.get("action") === "agent"}
      onOpen={async (kind, id) => {
        if (directBranch) {
          navigate(
            "/jira?view=workspace&record=" +
              kind +
              "&id=" +
              encodeURIComponent(id),
          );
          return;
        }
        await load();
        setOpened({ kind, id });
      }}
    />
  );

  if (directBranch) {
    return (
      <>
        <Link className="text-link kx-back" to="/jira?view=project-branches">
          ← Branches
        </Link>
        {branchEditor}
      </>
    );
  }

  if (
    opened &&
    deepLink?.id &&
    (opened.kind === "proposal" || opened.kind === "publication")
  ) {
    function openRecord(kind: string, id: string) {
      navigate(
        "/jira?view=workspace&record=" + kind + "&id=" + encodeURIComponent(id),
      );
    }

    return (
      <>
        <PageTitle
          title={opened.kind === "proposal" ? "Review proposal" : "Publication"}
          actions={
            <Link className="text-link" to="/jira?view=project-reviews">
              Back to reviews
            </Link>
          }
        />
        {opened.kind === "proposal" ? (
          <WorkspaceProposalReview
            key={opened.id}
            id={opened.id}
            onBranch={async (id) => openRecord("branch", id)}
            onApproved={async (id) => openRecord("publication", id)}
          />
        ) : (
          <WorkspaceReceipt
            key={opened.id}
            id={opened.id}
            onBranch={async (id) => openRecord("branch", id)}
            onReview={(id) => openRecord("proposal", id)}
            onCheckpoint={async (id) => openRecord("checkpoint", id)}
          />
        )}
      </>
    );
  }

  if (deepLink?.kind === "session" && deepLink.id) {
    return (
      <>
        <PageTitle
          title="Agent task"
          actions={
            <Link className="text-link" to="/jira?view=agents">
              Back to agents
            </Link>
          }
        />
        <WorkspaceSession id={deepLink.id} />
      </>
    );
  }

  if (deepLink?.kind === "checkpoint" && deepLink.id) {
    const selected = workspace?.checkpoints.find(
      ({ id }) => id === deepLink.id,
    );
    return (
      <>
        <PageTitle
          title="History"
          actions={
            <Link className="text-link" to="/jira?view=history">
              Back to History
            </Link>
          }
        />
        {error && (
          <p role="alert" className="live-error">
            <ErrorNotice error={error} />
          </p>
        )}
        {selected && workspace ? (
          <CheckpointReview
            key={selected.id}
            checkpoint={selected}
            entries={workspace.checkpoints}
            onBranch={async (id) => {
              navigate(
                "/jira?view=workspace&record=branch&id=" +
                  encodeURIComponent(id),
              );
            }}
          />
        ) : (
          !error && <p role="status">Opening saved version…</p>
        )}
      </>
    );
  }

  return (
    <>
      {!settingsOnly && (
        <PageTitle
          title="Project workspace"
          description="Save project versions and compare changes."
          actions={
            <div className="live-heading-actions">
              <Link
                className="button button-secondary button-normal"
                to="/jira?view=compare-decision"
              >
                Compare decision options
              </Link>
              <Link className="text-link" to="/jira">
                Back to review home
              </Link>
            </div>
          }
        />
      )}
      {busy && <Feedback kind="loading">{busy}</Feedback>}
      {error && (
        <p role="alert" className="live-error">
          <ErrorNotice error={error} />
        </p>
      )}
      {!settingsOnly && (
        <details className="card padded-card workspace-card">
          <summary>Help and tutorials</summary>
          <LiveCheckoutDemo
            onBranch={async (id) => {
              await load();
              setOpened({ kind: "branch", id });
            }}
            onCheckpoint={async (id) => {
              await load();
              setOpened({ kind: "checkpoint", id });
            }}
          />
        </details>
      )}
      <CrossProjectImpact />
      {workspace?.canManage && templates.length > 0 && (
        <TemplateSettings
          templates={templates}
          onSaved={(saved) =>
            setTemplates((items) =>
              items.map((item) => (item.id === saved.id ? saved : item)),
            )
          }
        />
      )}
      {!workspace && !busy && (
        <div className="live-heading-actions">
          <Button onClick={() => void perform("Loading workspace…", load)}>
            Retry
          </Button>
          <Button
            onClick={() =>
              void perform("Preparing workspace storage…", async () => {
                await workspaceRequest("initialize");
                await load();
              })
            }
          >
            Prepare workspace storage
          </Button>
        </div>
      )}
      {workspace?.canManage && (
        <section className="card padded-card workspace-card">
          <h2>Milestone sources</h2>
          {
            <div>
              <p>
                Find this project's Jira tasks and suggest linked pages or pages
                in a Confluence space with the same key.
              </p>
              <Button
                disabled={!!busy}
                onClick={() =>
                  void perform("Finding project sources…", async () => {
                    const result =
                      await workspaceRequest<DiscoveredSources>("discover");
                    setDiscovered(result);
                    setSelectedPages([
                      ...new Set([
                        ...(workspace.scope?.sources
                          .filter((source) => source.kind === "confluence")
                          .map((source) => source.id) ?? []),
                        ...result.pages.map((page) => page.id),
                      ]),
                    ]);
                  })
                }
              >
                Find tasks and pages
              </Button>
              {discovered && (
                <div>
                  <h3>Jira tasks</h3>
                  {discovered.issues.length ? (
                    <ul>
                      {discovered.issues.map((issue) => (
                        <li key={issue.id}>
                          {issue.key} · {issue.title}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p>No Jira tasks.</p>
                  )}
                  {discovered.issuesTruncated && (
                    <p role="status">
                      Only the first 20 tasks can be included in this
                      checkpoint.
                    </p>
                  )}
                  <h3>Suggested Confluence pages</h3>
                  <p>Confirm the pages that belong to this project.</p>
                  {workspace.scope && (
                    <p>
                      Existing sources outside these suggestions remain
                      selected. Use advanced source selection to remove them.
                    </p>
                  )}
                  {discovered.pages.map((page) => (
                    <label key={page.id} style={{ display: "block" }}>
                      <input
                        type="checkbox"
                        checked={selectedPages.includes(page.id)}
                        onChange={(event) =>
                          setSelectedPages((current) =>
                            event.target.checked
                              ? [...current, page.id]
                              : current.filter((id) => id !== page.id),
                          )
                        }
                      />{" "}
                      {page.title}
                    </label>
                  ))}
                  {discovered.pageError && (
                    <p role="status">{discovered.pageError}</p>
                  )}
                  {!discovered.pages.length && !discovered.pageError && (
                    <p>No matching pages found.</p>
                  )}
                  {discovered.pagesTruncated && (
                    <p role="status">Only the first five pages are shown.</p>
                  )}
                  {discovered.relationshipsIncomplete && (
                    <p role="status">
                      Some Jira links could not be checked. Suggested pages may
                      be incomplete.
                    </p>
                  )}
                  <Button
                    variant="primary"
                    disabled={
                      !!busy ||
                      (!discovered.issues.length && !selectedPages.length)
                    }
                    onClick={() =>
                      void perform(
                        "Saving the initial project state…",
                        async () => {
                          await workspaceRequest("saveScope", {
                            issues: [
                              ...discovered.issues.map((issue) => issue.key),
                              ...(workspace.scope?.sources
                                .filter(
                                  (source) =>
                                    source.kind === "jira" &&
                                    !discovered.issues.some(
                                      (issue) => issue.id === source.id,
                                    ),
                                )
                                .map((source) => source.id) ?? []),
                            ],
                            pages: selectedPages,
                            revision: workspace.scope?.revision ?? 0,
                          });
                          try {
                            await workspaceRequest("capture", {
                              requestId: initialCapture.current,
                              name: workspace.checkpoints.length
                                ? "Sources updated"
                                : "Initial project state",
                            });
                            initialCapture.current = crypto.randomUUID();
                            setDiscovered(undefined);
                          } finally {
                            await load();
                          }
                        },
                      )
                    }
                  >
                    Save selection and project version
                  </Button>
                  <p className="muted">
                    Save a named version of the tasks and pages selected here.
                    History also shows versions saved by automatic tracking.
                  </p>
                </div>
              )}
            </div>
          }
          <details>
            <summary>Advanced source selection</summary>
            <form
              onSubmit={(e) => void saveScope(e)}
              className="workspace-form"
            >
              <label>
                Jira task keys or IDs
                <textarea
                  rows={2}
                  value={issues}
                  onChange={(e) => setIssues(e.target.value)}
                  placeholder="PAY-12, PAY-15"
                  disabled={!!busy}
                />
              </label>
              <label>
                Confluence page URLs or IDs
                <textarea
                  rows={2}
                  value={pages}
                  onChange={(e) => setPages(e.target.value)}
                  disabled={!!busy}
                />
              </label>
              <p className="muted">
                Choose up to 20 Jira tasks and 5 Confluence pages for a
                milestone.
              </p>
              <Button
                type="submit"
                disabled={!!busy || (!issues.trim() && !pages.trim())}
              >
                Save selection
              </Button>
            </form>
          </details>
        </section>
      )}
      {workspace && !workspace.scope && !workspace.canManage && (
        <Notice>
          Ask a Jira project administrator to choose the workspace sources.
        </Notice>
      )}
      {workspace?.canManage && workspace.scope && (
        <details className="card padded-card workspace-card">
          <summary>Session retention</summary>
          <WorkspaceRetention />
        </details>
      )}
      {!settingsOnly &&
        workspace &&
        (workspace.scope || workspace.checkpoints.length > 0) && (
          <section className="card padded-card workspace-card">
            <h2>Project checkpoints</h2>
            {workspace.scope && (
              <form
                className="workspace-form"
                onSubmit={(e) => void capture(e)}
              >
                <label>
                  Version name
                  <input
                    maxLength={100}
                    required
                    value={name}
                    placeholder="Before checkout launch"
                    onChange={(e) => setName(e.target.value)}
                    disabled={!!busy}
                  />
                </label>
                <Button
                  type="submit"
                  variant="primary"
                  disabled={!!busy || !name.trim()}
                >
                  Save project version
                </Button>
              </form>
            )}
            {workspace.checkpoints.length ? (
              <ul className="workspace-records">
                {workspace.checkpoints.map((entry) => (
                  <li key={entry.id}>
                    <Button
                      variant="ghost"
                      onClick={() =>
                        setOpened({ kind: "checkpoint", id: entry.id })
                      }
                    >
                      {entry.name}
                    </Button>
                    <small>
                      {entry.sourceCount} sources ·{" "}
                      {entry.finishedAt
                        ? projectDate(entry.finishedAt)
                        : "Save in progress"}
                    </small>
                    {!entry.finishedAt && workspace.canManage && (
                      <Button
                        disabled={!!busy}
                        onClick={() =>
                          void perform("Finishing the capture…", async () => {
                            await workspaceRequest("capture", {
                              requestId: entry.id,
                              name: entry.name,
                            });
                            await load();
                          })
                        }
                      >
                        Finish saving
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <p>No project checkpoints saved yet.</p>
            )}
          </section>
        )}
      {!settingsOnly && workspace?.branches.length ? (
        <section className="card padded-card workspace-card">
          <h2>Shared branches</h2>
          <ul className="workspace-records">
            {workspace.branches.map((branch) => (
              <li key={branch.id}>
                <Button
                  variant="ghost"
                  onClick={() => setOpened({ kind: "branch", id: branch.id })}
                >
                  {branch.name}
                </Button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {!settingsOnly &&
        !!workspace &&
        (workspace.proposals.length > 0 ||
          workspace.runs.length > 0 ||
          workspace.publications.length > 0) && (
          <section className="card padded-card workspace-card">
            <h2>Reviews and agent tasks</h2>
            <ul className="workspace-records">
              {workspace.proposals.map((entry) => (
                <li key={entry.id}>
                  <Button
                    variant="ghost"
                    onClick={() =>
                      setOpened({ kind: "proposal", id: entry.id })
                    }
                  >
                    {entry.name}
                  </Button>
                </li>
              ))}
              {workspace.runs.map((entry) => (
                <li key={entry.id}>
                  <Button
                    variant="ghost"
                    onClick={() => setOpened({ kind: "session", id: entry.id })}
                  >
                    Codex task · {projectDate(entry.createdAt)}
                  </Button>
                </li>
              ))}
              {workspace.publications.map((entry) => (
                <li key={entry.id}>
                  <Button
                    variant="ghost"
                    onClick={() =>
                      setOpened({ kind: "publication", id: entry.id })
                    }
                  >
                    Publication · {entry.id.slice(0, 8)}
                  </Button>
                </li>
              ))}
            </ul>
          </section>
        )}
      {opened?.kind === "proposal" && (
        <WorkspaceProposalReview
          key={opened.id}
          id={opened.id}
          onBranch={async (id) => {
            await load();
            setOpened({ kind: "branch", id });
          }}
          onApproved={async (id) => {
            await load();
            setOpened({ kind: "publication", id });
          }}
        />
      )}
      {opened?.kind === "publication" && (
        <WorkspaceReceipt
          key={opened.id}
          id={opened.id}
          onBranch={async (id) => {
            await load();
            setOpened({ kind: "branch", id });
          }}
          onReview={(id) => setOpened({ kind: "proposal", id })}
          onCheckpoint={async (id) => {
            await load();
            setOpened({ kind: "checkpoint", id });
          }}
        />
      )}
      {opened?.kind === "session" && (
        <WorkspaceSession key={opened.id} id={opened.id} />
      )}
      {opened?.kind === "checkpoint" && workspace && (
        <CheckpointReview
          key={opened.id}
          checkpoint={workspace.checkpoints.find(
            (entry) => entry.id === opened.id,
          )}
          entries={workspace.checkpoints}
          onBranch={async (id) => {
            await load();
            setOpened({ kind: "branch", id });
          }}
        />
      )}
      {branchEditor}
      {!settingsOnly && (
        <section className="card padded-card workspace-card">
          <WorkspaceDecisionSearch
            onOpen={(id) => setOpened({ kind: "publication", id })}
            onBranch={async (id) => {
              await load();
              setOpened({ kind: "branch", id });
            }}
          />
        </section>
      )}
    </>
  );
}

function CheckpointReview({
  checkpoint,
  entries,
  onBranch,
}: {
  checkpoint: CheckpointSummary | undefined;
  entries: CheckpointSummary[];
  onBranch: (id: string) => Promise<void>;
}) {
  const id = checkpoint?.id;
  const [coverage, setCoverage] = useState<Coverage>();
  const [source, setSource] = useState<SourceRef>();
  const [target, setTarget] = useState("");
  const [comparison, setComparison] = useState<Comparison>();
  const [stateComparison, setStateComparison] =
    useState<ProjectStateComparison>();
  const [stateComparisonError, setStateComparisonError] = useState<UiError | string>("");
  const [branch, setBranch] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<UiError | string>("");
  const [older, setOlder] = useState<CheckpointSummary[]>([]);
  const [olderCursor, setOlderCursor] = useState<{
    at: string;
    id: string;
  } | null>();
  const [loadingOlder, setLoadingOlder] = useState(false);
  async function loadOlderComparisons() {
    setLoadingOlder(true);
    try {
      type Page = {
        checkpoints: CheckpointSummary[];
        next: { at: string; id: string } | null;
      };
      const first =
        olderCursor === undefined
          ? await workspaceRequest<Page>("checkpointHistory")
          : undefined;
      const cursor = first ? first.next : olderCursor;
      if (!cursor) {
        setOlderCursor(null);
        return;
      }
      const page = await workspaceRequest<Page>("checkpointHistory", {
        cursor,
      });
      setOlder((current) => [...current, ...page.checkpoints]);
      setOlderCursor(page.next);
    } catch (err) {
      setError(projectError(err, "load earlier versions"));
    } finally {
      setLoadingOlder(false);
    }
  }
  useEffect(() => {
    if (!id) return;
    let active = true;
    workspaceRequest<Coverage>("coverage", { checkpointId: id }).then(
      (result) => {
        if (active) {
          setCoverage(result);
          setSource(result.sources[0]?.source);
        }
      },
      (err) => {
        if (active) setError(projectError(err, "load this project version"));
      },
    );
    return () => {
      active = false;
    };
  }, [id]);
  useEffect(() => {
    if (!id || !source) return;
    let active = true;
    setComparison(undefined);
    workspaceRequest<Comparison>("compare", {
      baseId: id,
      currentId: target || undefined,
      source,
    }).then(
      (value) => {
        if (active) setComparison(value);
      },
      (err) => {
        if (active) setError(projectError(err, "compare source versions"));
      },
    );
    return () => {
      active = false;
    };
  }, [id, source, target]);

  const recordedAt = checkpoint?.recordedAt;
  const candidates = [
    ...new Map(
      [...entries, ...older].map((entry) => [entry.id, entry]),
    ).values(),
  ];
  const comparingStates =
    !!recordedAt &&
    candidates.some((entry) => entry.id === target && entry.recordedAt);
  useEffect(() => {
    setStateComparison(undefined);
    setStateComparisonError("");
    if (!id || !comparingStates) return;
    let active = true;
    workspaceRequest<ProjectStateComparison>("compareProjectStates", {
      baseId: id,
      targetId: target,
    }).then(
      (value) => {
        if (active) setStateComparison(value);
      },
      (reason) => {
        if (active) setStateComparisonError(projectError(reason, "compare project versions"));
      },
    );
    return () => {
      active = false;
    };
  }, [id, target, comparingStates]);

  if (!checkpoint) return null;
  const checkpointId = checkpoint.id;
  const savedSource = checkpoint.automatic ? coverage?.sources[0] : undefined;
  const heading = savedSource
    ? sourceLabel(savedSource.source, savedSource.label)
    : checkpoint.automatic
      ? "Saved source version"
      : checkpoint.name;
  return (
    <section className="card padded-card workspace-card">
      <h2>{heading}</h2>
      {checkpoint.finishedAt && (
        <details className="kx-disclosure">
          <summary>Create branch from this version</summary>
          <form
            className="workspace-form"
            onSubmit={async (e) => {
              e.preventDefault();
              setError("");
              setBusy(true);
              try {
                const result = await workspaceRequest<Branch>("createBranch", {
                  checkpointId,
                  name: branch,
                  requestId: crypto.randomUUID(),
                });
                await onBranch(result.id);
              } catch (err) {
                setError(projectError(err, "create this branch"));
              } finally {
                setBusy(false);
              }
            }}
          >
            <label>
              New branch name
              <input
                value={branch}
                onChange={(e) => setBranch(e.target.value)}
                maxLength={100}
                required
                disabled={busy}
              />
            </label>
            <Button disabled={busy || !branch.trim()} type="submit">
              Create branch
            </Button>
          </form>
        </details>
      )}
      {recordedAt ? (
        <>
          <p>
            Recorded {projectDate(recordedAt)}. Each source shows its last saved
            version at that time.
          </p>
          <p>This view includes recorded sources that you can access.</p>
          {checkpoint.limited && (
            <p>
              This view includes the 40 most recently captured sources at that
              time.
            </p>
          )}
        </>
      ) : (
        <p>
          {checkpoint.finishedAt ? "Saved " : "Saving since "}
          {projectDate(checkpoint.finishedAt ?? checkpoint.startedAt)}
        </p>
      )}
      {error && (
        <p role="alert" className="live-error">
          <ErrorNotice error={error} />
        </p>
      )}
      {checkpoint.finishedAt && source?.kind === "confluence" && (
        <DecisionRechecks
          key={checkpointId + ":" + sourceKey(source)}
          checkpointId={checkpointId}
          source={source}
          onBranch={onBranch}
        />
      )}
      {coverage ? (
        <>
          {recordedAt && (
            <p>
              {countLabel(
                coverage.sources.filter(
                  ({ source, status }) =>
                    source.kind === "jira" && status === "captured",
                ).length,
                "Jira task",
              )}
              {" · "}
              {countLabel(
                coverage.sources.filter(
                  ({ source, status }) =>
                    source.kind === "confluence" && status === "captured",
                ).length,
                "Confluence page",
              )}
            </p>
          )}
          {coverage.unavailable > 0 && (
            <p>
              {countLabel(coverage.unavailable, "source is", "sources are")}{" "}
              unavailable to this account.
            </p>
          )}
          <SourcePicker
            coverage={coverage}
            source={source}
            onSelect={setSource}
          />
        </>
      ) : (
        !error && <p role="status">Checking access…</p>
      )}
      {source && (
        <>
          <label className="live-select">
            Compare with
            <select
              value={target}
              onChange={(e) => {
                setError("");
                setTarget(e.target.value);
              }}
            >
              <option value="">Current Jira or Confluence</option>
              {candidates
                .filter(
                  (entry) =>
                    entry.id !== id &&
                    entry.finishedAt &&
                    (!recordedAt || entry.recordedAt),
                )
                .map((entry) => (
                  <option key={entry.id} value={entry.id}>
                    {entry.name} ·{" "}
                    {projectDate(
                      entry.recordedAt ?? entry.finishedAt ?? entry.startedAt,
                    )}
                  </option>
                ))}
            </select>
          </label>
          {entries.length >= 25 && olderCursor !== null && (
            <Button
              disabled={loadingOlder}
              onClick={() => void loadOlderComparisons()}
            >
              {loadingOlder ? "Loading…" : "Load older versions to compare"}
            </Button>
          )}
          {recordedAt &&
            !candidates.some(
              (entry) => entry.id !== id && entry.recordedAt,
            ) && (
              <p>
                To compare project states, open a second time from recorded
                history.
              </p>
            )}
          {comparingStates && (
            <div>
              <h3>Changes across the project</h3>
              {stateComparisonError ? (
                <p role="alert" className="live-error">
                  <ErrorNotice error={stateComparisonError} />
                </p>
              ) : stateComparison ? (
                <>
                  <p>
                    {
                      stateComparison.sources.filter(
                        ({ status }) => status === "same",
                      ).length
                    }{" "}
                    unchanged ·{" "}
                    {
                      stateComparison.sources.filter(
                        ({ status }) => status === "changed",
                      ).length
                    }{" "}
                    changed ·{" "}
                    {stateComparison.unavailable +
                      stateComparison.sources.filter(
                        ({ status }) => status === "unavailable",
                      ).length}{" "}
                    unavailable
                  </p>
                  <ul className="workspace-records">
                    {stateComparison.sources
                      .filter(
                        ({ status }) =>
                          status !== "same" && status !== "unavailable",
                      )
                      .map((entry) => (
                        <li key={sourceKey(entry.source)}>
                          {coverage?.sources.some(
                            ({ source }) =>
                              sourceKey(source) === sourceKey(entry.source),
                          ) ? (
                            <button
                              type="button"
                              className="button button-secondary button-normal"
                              onClick={() => setSource(entry.source)}
                            >
                              {sourceLabel(entry.source, entry.label)}
                            </button>
                          ) : (
                            sourceLabel(entry.source, entry.label)
                          )}
                          <small>
                            {entry.status === "changed"
                              ? "Changed"
                              : entry.status === "only_before"
                                ? "Only in this state"
                                : "Only in compared state"}
                          </small>
                        </li>
                      ))}
                  </ul>
                </>
              ) : (
                <p role="status">Comparing project states…</p>
              )}
            </div>
          )}
          {comparison ? (
            <SavedVersionComparison
              comparison={comparison}
              earlierLabel={recordedAt ? "This project state" : "Saved version"}
              laterLabel={
                target
                  ? comparingStates
                    ? "Compared project state"
                    : "Compared version"
                  : "Current version"
              }
            />
          ) : (
            !error && <p role="status">Opening versions…</p>
          )}
        </>
      )}
      {checkpoint.finishedAt && (
        <details className="kx-disclosure">
          <summary>Export options</summary>
          <Button
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              setError("");
              try {
                downloadJson(
                  "kinlet-checkpoint-" + checkpointId.slice(0, 8) + ".json",
                  await workspaceRequest("exportCheckpoint", { checkpointId }),
                );
              } catch (err) {
                setError(projectError(err, "download the saved sources"));
              } finally {
                setBusy(false);
              }
            }}
          >
            Download saved sources (JSON)
          </Button>
        </details>
      )}
    </section>
  );
}

function SourcePicker({
  coverage,
  source,
  onSelect,
}: {
  coverage: Coverage;
  source?: SourceRef;
  onSelect: (source: SourceRef) => void;
}) {
  if (!coverage.sources.length)
    return <p>You don’t have access to any tasks or pages in this version.</p>;
  return (
    <label className="live-select kx-source-select">
      Task or page
      <select
        value={source ? sourceKey(source) : ""}
        onChange={(event) => {
          const choice = coverage.sources.find(
            (item) => sourceKey(item.source) === event.target.value,
          );
          if (choice) onSelect(choice.source);
        }}
      >
        {(["jira", "confluence"] as const).map((kind) => {
          const records = coverage.sources.filter(
            (item) => item.source.kind === kind,
          );
          return (
            records.length > 0 && (
              <optgroup
                key={kind}
                label={kind === "jira" ? "Jira tasks" : "Confluence pages"}
              >
                {records.map((item) => (
                  <option
                    key={sourceKey(item.source)}
                    value={sourceKey(item.source)}
                  >
                    {sourceLabel(item.source, item.label)}
                    {item.status !== "captured" ? " · version unavailable" : ""}
                  </option>
                ))}
              </optgroup>
            )
          );
        })}
      </select>
    </label>
  );
}

function SavedVersionComparison({
  comparison: { saved, current },
  earlierLabel,
  laterLabel,
}: {
  comparison: Comparison;
  earlierLabel: string;
  laterLabel: string;
}) {
  const versions = (
    <div className="live-versions">
      <Version heading={earlierLabel} observation={saved} />
      <Version heading={laterLabel} observation={current} />
    </div>
  );
  if (saved.status !== "captured" || current.status !== "captured")
    return versions;
  const before = saved.version;
  const after = current.version;
  const fields = [
    { label: "Title", before: before.title, after: after.title },
    {
      label: fieldLabel("body", before.source.kind),
      before: plainText(before.body),
      after: plainText(after.body),
    },
    { label: "Status", before: before.status ?? "", after: after.status ?? "" },
    {
      label: "Priority",
      before: before.priority?.name ?? "",
      after: after.priority?.name ?? "",
    },
  ].filter((field) => field.before !== field.after);
  return (
    <div className="kx-version-changes">
      {fields.length ? (
        <>
          <h3>What changed</h3>
          {fields.map((field) => (
            <FieldDifference
              key={field.label}
              {...field}
              showVersions={false}
            />
          ))}
        </>
      ) : (
        <p>No differences in the text, status or priority.</p>
      )}
      <details className="kx-disclosure">
        <summary>Read both versions</summary>
        {versions}
      </details>
    </div>
  );
}

function Version({
  heading,
  observation,
}: {
  heading: string;
  observation: Observation;
}) {
  return (
    <article>
      <h3>{heading}</h3>
      {observation.status === "captured" ? (
        <>
          <strong>{observation.version.title}</strong>
          <p className="plan-wording">
            {plainText(observation.version.body) || "No text"}
          </p>
          <small>
            {observation.version.status} {observation.version.priority?.name}
          </small>
        </>
      ) : (
        <p>
          {observation.status === "too_large"
            ? "This item was too large to save."
            : observation.status === "pending"
              ? "This version is still being saved."
              : "Source unavailable."}
        </p>
      )}
    </article>
  );
}

function BranchEditor({
  branchId,
  onOpen,
  templates,
  canManage,
  startWithAgent,
}: {
  branchId: string;
  templates: ReviewTemplate[];
  canManage: boolean;
  startWithAgent: boolean;
  onOpen: (
    kind: "proposal" | "session" | "branch",
    id: string,
  ) => Promise<void>;
}) {
  const [agentMode, setAgentMode] = useState(startWithAgent);
  const [forkName, setForkName] = useState("");
  const [older, setOlder] = useState<{
    revision: number;
    createdAt: string;
    changes: DraftChange[];
  }>();
  const [priorityId, setPriorityId] = useState("");
  const [proposalName, setProposalName] = useState("");
  const [objective, setObjective] = useState("");
  const [instructions, setInstructions] = useState("");
  const [focusSource, setFocusSource] = useState("");
  const [dirty, setDirty] = useState(false);
  const [pendingSource, setPendingSource] = useState<SourceRef>();
  const [templateId, setTemplateId] = useState("");
  const [citations, setCitations] = useState<
    NonNullable<DraftChange["citations"]>
  >({});
  const [disputed, setDisputed] = useState<ReviewField[]>([]);
  const [draft, setDraft] = useState<DraftWorkspace>();
  const [decision, setDecision] = useState<DecisionFollowUps | null>(null);
  const [coverage, setCoverage] = useState<Coverage>();
  const [source, setSource] = useState<SourceRef>();
  const [comparison, setComparison] = useState<Comparison>();
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState<UiError | string>("");
  const repair = draft?.branch.repair;
  const repairField = repair
    ? fieldLabel(repair.field, repair.source.kind)
    : undefined;
  const submissionHintId = useId();
  const savedRepair = repair
    ? draft?.changes.find(
        (change) => sourceKey(change.source) === sourceKey(repair.source),
      )
    : undefined;
  const repairEvidence = repair
    ? (dirty ? citations : savedRepair?.citations)?.[repair.field]
    : undefined;
  const submissionHint =
    repair && !repairEvidence?.some(({ required }) => required)
      ? "Add a quote under Replacement evidence, then save the draft."
      : dirty || (repair && (draft?.branch.revision ?? 0) < 2)
        ? "Save your changes before submitting this proposal."
        : "";
  async function refresh() {
    const [record, savedDecision] = await Promise.all([
      workspaceRequest<DraftWorkspace>("branch", { branchId }),
      workspaceRequest<DecisionFollowUps | null>("branchDecision", {
        branchId,
      }),
    ]);
    const visible = await workspaceRequest<Coverage>("coverage", {
      checkpointId: record.base.id,
    });
    setDraft(record);
    const followUps = savedDecision?.plan ? savedDecision : null;
    setDecision(followUps);
    setCoverage(visible);
    setSource(
      (previous) =>
        record.branch.repair?.source ??
        (previous &&
        visible.sources.some(
          (item) => sourceKey(item.source) === sourceKey(previous),
        )
          ? previous
          : (
              visible.sources.find(
                ({ source }) =>
                  source.kind === "confluence" &&
                  source.id === followUps?.plan.id,
              ) ??
              visible.sources.find(({ source }) =>
                record.changes.some(
                  (change) => sourceKey(change.source) === sourceKey(source),
                ),
              ) ??
              visible.sources[0]
            )?.source),
    );
  }
  useEffect(() => {
    void refresh().catch((err) => setError(projectError(err, "open this branch")));
  }, [branchId]);
  useEffect(() => {
    if (!draft || !source) return;
    let active = true;
    setComparison(undefined);
    workspaceRequest<Comparison>("compare", {
      baseId: draft.base.id,
      source,
    }).then(
      (value) => {
        if (!active) return;
        setComparison(value);
        if (value.saved.status === "captured") {
          const previous = draft.changes.find(
            (change) => sourceKey(change.source) === sourceKey(source),
          );
          setTitle(previous?.title ?? value.saved.version.title);
          setPriorityId(
            previous?.priorityId ?? value.saved.version.priority?.id ?? "",
          );
          setBody(previous?.body ?? plainText(value.saved.version.body));
          setCitations(previous?.citations ?? {});
          setDisputed(previous?.disputed ?? []);
          setDirty(false);
        }
      },
      (err) => {
        if (active) setError(projectError(err, "compare this source"));
      },
    );
    return () => {
      active = false;
    };
  }, [draft, source]);

  async function save(e: { preventDefault(): void }, restoring = false) {
    e.preventDefault();
    if (!draft || !source || comparison?.saved.status !== "captured") return;
    setBusy(true);
    setError("");
    setNotice("");
    const base = comparison.saved.version;
    const change: DraftChange = {
      source,
      title,
      body,
      ...(priorityId && priorityId !== base.priority?.id && { priorityId }),
    };
    if (repair ? repair.field !== "title" : title === base.title)
      delete change.title;
    if (repair ? repair.field !== "body" : body === plainText(base.body))
      delete change.body;
    if (repair?.field === "priority") change.priorityId = priorityId;
    else if (repair) delete change.priorityId;
    if (restoring && comparison.current.status === "captured") {
      const live = comparison.current.version;
      change.title = live.title === base.title ? undefined : base.title;
      change.body =
        plainText(live.body) === plainText(base.body)
          ? undefined
          : plainText(base.body);
      change.priorityId =
        live.priority?.id === base.priority?.id ? undefined : base.priority?.id;
    }
    if (!restoring) {
      const active = reviewFields.filter(
        (field) =>
          change[field === "priority" ? "priorityId" : field] !== undefined,
      );
      change.citations = Object.fromEntries(
        active.flatMap((field) =>
          citations[field]?.length ? [[field, citations[field]]] : [],
        ),
      );
      change.disputed = disputed.filter((field) => active.includes(field));
    }
    try {
      await workspaceRequest("saveDraft", {
        branchId,
        expectedRevision: draft.branch.revision,
        requestId: crypto.randomUUID(),
        change,
      });
      await refresh();
      if (pendingSource) setSource(pendingSource);
      setPendingSource(undefined);
      setNotice("Draft saved.");
    } catch (err) {
      setError(projectError(err, "save this draft"));
    } finally {
      setBusy(false);
    }
  }

  async function openWork(event: FormEvent, kind: "session" | "proposal") {
    event.preventDefault();
    if (!draft || busy || (kind === "proposal" && submissionHint)) return;
    setBusy(true);
    setError("");
    const focus = coverage?.sources.find(
      (item) => sourceKey(item.source) === focusSource,
    );
    const contextDirections = [
      focus ? "Start with this saved source: " + focus.label : "",
      instructions.trim(),
    ]
      .filter(Boolean)
      .join("\n\n");
    try {
      if (kind === "session" && contextDirections.length > 4000)
        throw new UserFacingError(
          "Shorten the additional instructions to include the focus source.",
        );
      const result = await workspaceRequest<{ id: string }>(
        kind === "session" ? "openRun" : "submitProposal",
        {
          branchId,
          expectedRevision: draft.branch.revision,
          requestId: crypto.randomUUID(),
          ...(templateId && { templateId }),
          ...(kind === "session"
            ? { objective, instructions: contextDirections }
            : { name: proposalName.trim() || draft.branch.name.slice(0, 100) }),
        },
      );
      await onOpen(kind, result.id);
    } catch (err) {
      setError(projectError(err, kind === "session" ? "prepare the Codex task" : "submit the proposal"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageTitle
        title={
          repair
            ? "Revise " + repairField?.toLowerCase()
            : (draft?.branch.name ?? "Branch")
        }
        description={
          draft ? (
            <>
              Starting version{" "}
              <Link
                className="text-link"
                to={recordLink("checkpoint", draft.base.id)}
              >
                {repair
                  ? projectDate(draft.base.finishedAt ?? draft.base.startedAt)
                  : draft.base.name}
              </Link>{" "}
              ·{" "}
              {draft.branch.revision
                ? "Draft saved"
                : "No saved edits"}
              {dirty && (
                <>
                  {" "}
                  · <Status tone="warning">Unsaved edits</Status>
                </>
              )}
            </>
          ) : (
            "Loading branch details…"
          )
        }
        actions={
          <Button
            disabled={busy}
            onClick={() => {
              setError("");
              void refresh().catch((err) => setError(projectError(err, "refresh this branch")));
            }}
          >
            Refresh branch
          </Button>
        }
      />
      <section className="card padded-card workspace-card kx-branch-editor">
        {error && <Feedback kind="error"><ErrorNotice error={error} /></Feedback>}
        {notice && <Feedback kind="success">{notice}</Feedback>}
        {!draft && !error && (
          <Feedback kind="loading">
            Loading saved drafts and source access…
          </Feedback>
        )}
        {repair && (
          <div className="kx-callout kx-callout-warning">
            <Status tone="warning">Restricted repair</Status>
            <h2>Only the {repairField?.toLowerCase()} can change</h2>
            <Link
              className="text-link"
              to={recordLink("proposal", repair.proposalId)}
            >
              Open the original proposal
            </Link>
          </div>
        )}
        {draft && (
          <div className="kx-segment" aria-label="Branch actions">
            <button
              type="button"
              aria-pressed={!agentMode}
              onClick={() => setAgentMode(false)}
            >
              {repair ? "Repair manually" : "Edit draft"}
            </button>
            <button
              type="button"
              aria-pressed={agentMode}
              onClick={() => {
                if (!objective && decision)
                  setObjective(
                    "Check the follow-ups for this decision and draft any needed Jira changes.",
                  );
                setAgentMode(true);
              }}
            >
              {repair ? "Give repair to Codex" : "Prepare Codex task"}
            </button>
          </div>
        )}
        {decision && (
          <section className="decision-option">
            <h3>Decision follow-ups</h3>
            <p>
              {decision.plan.title} · Based on Confluence v
              {decision.plan.version}
            </p>
            <blockquote className="decision-quote">
              {decision.option.wording}
            </blockquote>
            <DecisionFindings findings={decision.findings} />
            {!!decision.unavailable && (
              <p className="muted">Some saved Jira tasks are unavailable.</p>
            )}
          </section>
        )}
        {!agentMode && (
          <>
            {coverage && !repair && (
              <SourcePicker
                coverage={coverage}
                source={source}
                onSelect={(next) => {
                  setError("");
                  setNotice("");
                  if (dirty) setPendingSource(next);
                  else setSource(next);
                }}
              />
            )}
            {pendingSource && (
              <div className="kx-callout kx-callout-warning">
                <p>Save your edits before switching, or discard them.</p>
                <div className="kx-actions">
                  <Button
                    size="small"
                    onClick={() => setPendingSource(undefined)}
                  >
                    Stay here
                  </Button>
                  <Button
                    size="small"
                    onClick={() => {
                      setSource(pendingSource);
                      setPendingSource(undefined);
                    }}
                  >
                    Discard and switch
                  </Button>
                </div>
              </div>
            )}
            {comparison && (
              <details className="kx-disclosure">
                <summary>Compare saved and current source</summary>
                <div className="live-versions">
                  <Version
                    heading="Starting state"
                    observation={comparison.saved}
                  />
                  <Version
                    heading="Current version"
                    observation={comparison.current}
                  />
                </div>
              </details>
            )}
            {comparison?.saved.status === "captured" && (
              <form className="workspace-form" onSubmit={(e) => void save(e)}>
                {(!repair || repair.field === "title") && (
                  <label>
                    Proposed title
                    <input
                      maxLength={255}
                      required
                      value={title}
                      onChange={(e) => {
                        setTitle(e.target.value);
                        setDirty(true);
                      }}
                      disabled={busy || (!!repair && repair.field !== "title")}
                    />
                  </label>
                )}
                {(!repair || repair.field === "body") && (
                  <label>
                    Proposed {fieldLabel("body", source?.kind).toLowerCase()}
                    <textarea
                      rows={6}
                      value={body}
                      onChange={(e) => {
                        setBody(e.target.value);
                        setDirty(true);
                      }}
                      disabled={busy || (!!repair && repair.field !== "body")}
                    />
                  </label>
                )}
                {source?.kind === "jira" &&
                  (!repair || repair.field === "priority") && (
                    <details
                      className="kx-disclosure"
                      open={repair?.field === "priority" || undefined}
                    >
                      <summary>Jira priority</summary>
                      <label>
                        Priority ID
                        <input
                          inputMode="numeric"
                          value={priorityId}
                          pattern="[0-9]*"
                          onChange={(e) => {
                            setPriorityId(e.target.value);
                            setDirty(true);
                          }}
                          disabled={
                            busy || (!!repair && repair.field !== "priority")
                          }
                        />
                      </label>
                    </details>
                  )}
                {coverage && draft && (
                  <CitationEditor
                    key={source ? sourceKey(source) : branchId}
                    checkpointId={draft.base.id}
                    onlyField={repair?.field}
                    repairEvidence={draft.repairEvidence}
                    expanded={!!repair}
                    coverage={coverage}
                    citations={citations}
                    onChange={(value) => {
                      setCitations(value);
                      setDirty(true);
                    }}
                    disputed={disputed}
                    onDispute={(value) => {
                      setDisputed(value);
                      setDirty(true);
                    }}
                  />
                )}
                <Button
                  type="submit"
                  variant="primary"
                  disabled={busy || !title.trim()}
                >
                  Save draft
                </Button>
              </form>
            )}
            {!repair &&
              comparison?.saved.status === "captured" &&
              comparison.current.status === "captured" && (
                <details className="kx-disclosure">
                  <summary>Restore a saved version</summary>
                  <Button
                    disabled={busy}
                    onClick={(event) => void save(event, true)}
                  >
                    Use saved version as draft
                  </Button>
                </details>
              )}
          </>
        )}
        {draft && !draft.branch.reviewTemplate && (
          <label className="live-select">
            Review template
            <select
              value={templateId}
              onChange={(event) => setTemplateId(event.target.value)}
            >
              <option value="">General review</option>
              {templates.map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </label>
        )}
        {draft?.branch.reviewTemplate ? (
          <details className="kx-disclosure">
            <summary>
              Review template · {draft.branch.reviewTemplate.name}
            </summary>
            <p>{draft.branch.reviewTemplate.instructions}</p>
          </details>
        ) : (
          templateId && (
            <p className="kx-meta">
              {templates.find((item) => item.id === templateId)?.instructions}
            </p>
          )
        )}
        {draft && agentMode && (
          <form
            className="workspace-form"
            onSubmit={(event) => void openWork(event, "session")}
          >
            <h2>{repair ? "Prepare a repair task" : "Prepare a Codex task"}</h2>
            {coverage && (
              <details className="kx-disclosure">
                <summary>
                  Saved sources ·{" "}
                  {countLabel(
                    coverage.sources.filter(
                      (entry) => entry.status === "captured",
                    ).length,
                    "readable item",
                  )}
                </summary>
                <ul className="kx-list">
                  {coverage.sources.map((entry) => (
                    <li key={sourceKey(entry.source)}>
                      {sourceLabel(entry.source, entry.label)}{" "}
                      <Status>
                        {entry.status === "captured"
                          ? "Included"
                          : "Unavailable"}
                      </Status>
                    </li>
                  ))}
                </ul>
                {!!coverage.unavailable && (
                  <p className="kx-meta">
                    Some sources are unavailable to this account.
                  </p>
                )}
              </details>
            )}
            <label>
              What should Codex do?
              <textarea
                maxLength={1000}
                value={objective}
                required
                rows={3}
                disabled={busy}
                placeholder={
                  repair
                    ? "Revise the held field using the current requirement."
                    : "Draft acceptance checks for payment retry."
                }
                onChange={(event) => setObjective(event.target.value)}
              />
            </label>
            {coverage?.sources.some((item) => item.status === "captured") && (
              <label>
                Start with (optional)
                <select
                  value={focusSource}
                  onChange={(event) => setFocusSource(event.target.value)}
                >
                  <option value="">No preferred item</option>
                  {coverage.sources
                    .filter((item) => item.status === "captured")
                    .map((item) => (
                      <option
                        key={sourceKey(item.source)}
                        value={sourceKey(item.source)}
                      >
                        {sourceLabel(item.source, item.label)}
                      </option>
                    ))}
                </select>
              </label>
            )}
            <details className="kx-disclosure">
              <summary>Additional instructions</summary>
              <label>
                Instructions
                <textarea
                  maxLength={focusSource ? 3550 : 4000}
                  value={instructions}
                  rows={3}
                  disabled={busy}
                  onChange={(event) => setInstructions(event.target.value)}
                />
              </label>
            </details>
            {decision && (
              <p className="muted">
                Includes related decisions you can access.
              </p>
            )}
            <Button
              type="submit"
              variant="primary"
              disabled={busy || !objective.trim()}
            >
              {busy ? "Preparing…" : "Prepare Codex instructions"}
            </Button>
          </form>
        )}
        {!agentMode && !!draft?.changes.length && (
          <form
            className="workspace-form kx-submit-draft"
            onSubmit={(event) => void openWork(event, "proposal")}
          >
            <h2>Send for review</h2>
            <label>
              Proposal title
              <input
                maxLength={100}
                value={proposalName}
                placeholder={draft.branch.name.slice(0, 100)}
                disabled={busy}
                onChange={(event) => setProposalName(event.target.value)}
              />
            </label>
            {submissionHint && (
              <p className="kx-meta" id={submissionHintId} role="status">
                {submissionHint}
              </p>
            )}
            <Button
              type="submit"
              variant="primary"
              disabled={busy || Boolean(submissionHint)}
              aria-describedby={submissionHint ? submissionHintId : undefined}
            >
              Submit proposal
            </Button>
          </form>
        )}
        {draft && (
          <BranchReferences
            key={draft.branch.id}
            branch={draft.branch}
            canManage={canManage}
          />
        )}
        {!!draft?.revisions.length && (
          <details>
            <summary>Draft history</summary>
            <ol>
              {draft.revisions.map((revision) => (
                <li key={revision.revision}>
                  <Button
                    variant="ghost"
                    size="small"
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true);
                      setError("");
                      setOlder(undefined);
                      try {
                        const saved = await workspaceRequest<{
                          revision: number;
                          changes: DraftChange[];
                        }>("revision", {
                          branchId,
                          revision: revision.revision,
                        });
                        setOlder({ ...saved, createdAt: revision.createdAt });
                      } catch (err) {
                        setError(projectError(err, "open this saved draft"));
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    View draft saved {projectDate(revision.createdAt)}
                  </Button>
                </li>
              ))}
            </ol>
            {older && (
              <article>
                <h3>Draft saved {projectDate(older.createdAt)}</h3>
                <form
                  className="workspace-form"
                  onSubmit={async (event) => {
                    event.preventDefault();
                    setBusy(true);
                    setError("");
                    try {
                      const fork = await workspaceRequest<{ id: string }>(
                        "forkRevision",
                        {
                          branchId,
                          revision: older.revision,
                          name: forkName,
                          requestId: crypto.randomUUID(),
                        },
                      );
                      await onOpen("branch", fork.id);
                    } catch (err) {
                      setError(projectError(err, "create a branch from this draft"));
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  <label>
                    New branch name
                    <input
                      value={forkName}
                      required
                      maxLength={100}
                      disabled={busy}
                      onChange={(event) => setForkName(event.target.value)}
                    />
                  </label>
                  <Button type="submit" disabled={busy || !forkName.trim()}>
                    Create branch from this draft
                  </Button>
                </form>
                {older.changes.length ? (
                  older.changes.map((change) => (
                    <div
                      className="workspace-choice"
                      key={sourceKey(change.source)}
                    >
                      <strong>
                        {coverage?.sources.find(
                          (item) =>
                            sourceKey(item.source) === sourceKey(change.source),
                        )?.label ?? "Source"}
                      </strong>
                      {change.title && <p>{change.title}</p>}
                      {change.body !== undefined && (
                        <p className="plan-wording">
                          {change.body || "Clear wording"}
                        </p>
                      )}
                      {change.priorityId && (
                        <p>Priority ID {change.priorityId}</p>
                      )}
                    </div>
                  ))
                ) : (
                  <p>No visible draft changes.</p>
                )}
              </article>
            )}
          </details>
        )}
      </section>
    </>
  );
}
