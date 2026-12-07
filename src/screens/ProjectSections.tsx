import type { ExampleWorkKept } from "../data/guided-checkout";
import type { Failure } from "../domain/workspace-errors";
import { ErrorNotice, failureNotice, projectError, type UiError } from "../components/ErrorNotice";
import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  ArrowUpRight,
  Bot,
  Clock3,
  FileText,
  GitBranch,
  History,
  Layers3,
  SquareCheck,
  Waypoints,
} from "lucide-react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { Button, PageTitle } from "../components/ui";
import {
  ActionLink,
  Empty,
  Feedback,
  Panel,
  Status,
  projectDate,
  projectDay,
  projectTime,
  countLabel,
  recordLink,
} from "../components/ProjectUI";
import { WorkspaceDecisionSearch } from "../components/WorkspaceWork";
import { JiraTaskPicker } from "../components/JiraReviewHome";
import type {
  Branch,
  CheckpointSummary,
  PublicationStep,
  Scope,
} from "../domain/workspace";
import { runtime } from "../platform/runtime";
import { workspaceRequest } from "../platform/workspace";
import { LiveWorkspace } from "./LiveWorkspace";

type WorkspaceSummary = {
  canManage: boolean;
  scope: Scope | null;
  checkpoints: CheckpointSummary[];
  branches: Branch[];
  runs: Array<{ id: string; branchId?: string; createdAt: string }>;
  proposals: Array<{
    id: string;
    name: string;
    createdAt: string;
    branchId?: string;
    runId?: string;
  }>;
  publications: Array<{
    id: string;
    proposalId?: string;
    approvedAt: string;
    steps?: PublicationStep["status"][];
  }>;
};
type HistoryPage = {
  checkpoints: CheckpointSummary[];
  next: { at: string; id: string } | null;
};
type TrackingStatus = {
  enabled: boolean;
  phase?: "issues" | "pages" | "linked";
  lastSuccessfulSync?: string;
  lastSyncCounts?: { issues: number; pages: number; additional: number };
  syncFailure?: Failure;
};
const routes = {
  history: "/jira?view=history",
  branches: "/jira?view=project-branches",
  agents: "/jira?view=agents",
  reviews: "/jira?view=project-reviews",
  settings: "/jira?view=settings",
  help: "/jira?view=help",
};
export type ProjectSection =
  | "overview"
  | "history"
  | "project-branches"
  | "agents"
  | "project-reviews"
  | "settings"
  | "help";

function useWorkspace() {
  const [data, setData] = useState<WorkspaceSummary>();
  const [error, setError] = useState<UiError | string>("");
  const [request, retry] = useState(0);
  useEffect(() => {
    let active = true;
    setError("");
    workspaceRequest<WorkspaceSummary>("load").then(
      (value) => {
        if (active) setData(value);
      },
      (reason) => {
        if (active)
          setError(projectError(reason, "load this project"));
      },
    );
    return () => {
      active = false;
    };
  }, [request]);
  return { data, error, retry: () => retry((value) => value + 1) };
}

const phaseLabels = {
  issues: "Jira tasks",
  pages: "Confluence pages",
  linked: "Additional pages",
};

function Tracking({
  canManage,
  compact,
  setScan,
}: {
  canManage: boolean;
  compact?: boolean;
  setScan?: (at: string) => void;
}) {
  const [status, setStatus] = useState<TrackingStatus>();
  const [error, setError] = useState<UiError | string>("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmStop, setConfirmStop] = useState(false);
  const initial =
    status?.enabled && !status.lastSuccessfulSync && !status.syncFailure;
  const scanAt = status?.lastSuccessfulSync;
  useEffect(() => {
    if (scanAt) setScan?.(scanAt);
  }, [scanAt, setScan]);
  async function refresh() {
    setStatus(await workspaceRequest<TrackingStatus>("trackingStatus"));
  }
  useEffect(() => {
    let active = true;
    // Poll only during the first scan. Subsequent scans are handled by Forge.
    async function check() {
      try {
        const next = await workspaceRequest<TrackingStatus>("trackingStatus");
        if (active) setStatus(next);
      } catch (reason) {
        if (active)
          setError(projectError(reason, "read tracking status"));
      }
    }
    // Most first scans finish while tracking is turned on. For a large
    // project, check every 10 seconds for two minutes, then every minute.
    let polls = 0;
    let timer: number | undefined;
    function schedule() {
      timer = window.setTimeout(async () => {
        polls++;
        await check();
        if (active) schedule();
      }, polls < 12 ? 10_000 : 60_000);
    }
    if (initial && !busy) schedule();
    if (!status && !error) void check();
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [initial, busy, !!status, !!error]);

  async function act(
    action?: "enableTracking" | "retryTracking" | "disableTracking",
  ) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      if (action) await workspaceRequest(action);
      await refresh();
      setConfirmStop(false);
      if (action === "disableTracking")
        setNotice(
          "Automatic tracking is off. Saved history is still available.",
        );
    } catch (reason) {
      const task =
        action === "enableTracking" ? "start tracking" :
        action === "disableTracking" ? "stop tracking" : "check for changes";
      setError(projectError(reason, task));
    } finally {
      setBusy(false);
    }
  }
  const counts = status?.lastSyncCounts;
  const badge =
    status &&
    (status.syncFailure && status.enabled ? (
      <Status tone="warning">Needs attention</Status>
    ) : initial ? (
      <Status tone="info">First scan</Status>
    ) : status.enabled ? (
      <Status tone="success">Tracking on</Status>
    ) : (
      <Status>Tracking off</Status>
    ));
  return (
    <Panel
      title={
        compact && status && !status.enabled
          ? "Start tracking this project"
          : "Automatic tracking"
      }
      action={badge}
      className={compact && status && !status.enabled ? "kx-onboarding" : ""}
    >
      {!status && !error && (
        <Feedback kind="loading">Checking tracking status…</Feedback>
      )}
      {status && !status.enabled && (
        <p>
          Automatically save supported versions of Jira tasks and Confluence
          pages that Kinlet can access. Use those versions to review proposed
          edits.
        </p>
      )}
      {initial && (
        <Feedback kind="loading">
          Saving the first versions
          {status.phase ? " · " + phaseLabels[status.phase] : ""}. Saved
          versions will appear in History.
        </Feedback>
      )}
      {status?.syncFailure && status.enabled && (
        <Feedback kind="error">
          <ErrorNotice error={failureNotice(status.syncFailure, "sync this project")} />
        </Feedback>
      )}
      {counts && (
        <div>
          <h3 className="kx-metric-label">Checked at the last sync</h3>
          <dl
            className="kx-metrics"
            aria-label="Items checked at the last sync"
          >
            <div>
              <dt>Jira tasks</dt>
              <dd>{counts.issues}</dd>
            </div>
            <div>
              <dt>Pages in the matching space</dt>
              <dd>{counts.pages}</dd>
            </div>
            {counts.additional > 0 && (
              <div>
                <dt>Other selected pages</dt>
                <dd>{counts.additional}</dd>
              </div>
            )}
          </dl>
        </div>
      )}
      {!compact && (
        <p className="kx-meta">
          Tracking checks tasks in this Jira project, pages in the matching
          Confluence space, and other selected pages, subject to source access
          and supported changes.
        </p>
      )}
      {status?.lastSuccessfulSync && (
        <p className="kx-meta">
          <Clock3 size={15} aria-hidden="true" /> Last successful sync{" "}
          <time dateTime={status.lastSuccessfulSync}>
            {projectDate(status.lastSuccessfulSync)}
          </time>
        </p>
      )}
      {status && !status.enabled && !canManage && (
        <p className="kx-meta">
          A Jira project administrator can turn on tracking.
        </p>
      )}
      {error && <Feedback kind="error"><ErrorNotice error={error} /></Feedback>}
      {notice && <Feedback kind="success">{notice}</Feedback>}
      <div className="kx-actions">
        {canManage && status && !status.enabled && (
          <Button
            variant="primary"
            disabled={busy}
            onClick={() => void act("enableTracking")}
          >
            {busy ? "Starting…" : "Turn on tracking"}
          </Button>
        )}
        {!compact && canManage && status?.enabled && (
          <>
            <Button disabled={busy} onClick={() => void act("retryTracking")}>
              {busy ? "Working…" : "Check for changes"}
            </Button>
            {status.syncFailure && (
              <Button
                disabled={busy}
                onClick={() => void act("enableTracking")}
              >
                Retry using my permissions
              </Button>
            )}
            {!confirmStop && (
              <Button
                variant="ghost"
                disabled={busy}
                onClick={() => setConfirmStop(true)}
              >
                Stop tracking
              </Button>
            )}
          </>
        )}
        {error && (
          <Button disabled={busy} onClick={() => void act()}>
            Reload tracking status
          </Button>
        )}
        {compact && status?.enabled && (
          <Link className="text-link" to={routes.settings}>
            Tracking settings
          </Link>
        )}
      </div>
      {confirmStop && (
        <div className="kx-callout">
          <p>Stop saving new versions? You can still open past versions.</p>
          <div className="kx-actions">
            <Button onClick={() => setConfirmStop(false)} disabled={busy}>
              Keep tracking
            </Button>
            <Button
              variant="danger"
              disabled={busy}
              onClick={() => void act("disableTracking")}
            >
              Stop automatic tracking
            </Button>
          </div>
        </div>
      )}
    </Panel>
  );
}

function activityTitle(entry: CheckpointSummary) {
  const source = entry.activitySource;
  if (!source) return entry.name;
  if (!source.title)
    return source.kind === "jira" ? "Jira task" : "Confluence page";
  return source.taskKey ? `${source.title} (${source.taskKey})` : source.title;
}

function HistoryView({
  workspace,
  compact = false,
  scan,
}: {
  workspace: WorkspaceSummary;
  compact?: boolean;
  scan?: string;
}) {
  const navigate = useNavigate();
  const [history, setHistory] = useState<HistoryPage>();
  const [error, setError] = useState<UiError | string>("");
  const [busy, setBusy] = useState("");
  const [filter, setFilter] = useState("all");
  const [query, setQuery] = useState("");
  const [milestone, setMilestone] = useState(false);
  const [name, setName] = useState("");
  const pending = useRef<{ name: string; id: string } | null>(null);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    setError("");
    workspaceRequest<HistoryPage>("checkpointHistory").then(
      (result) => {
        if (active) setHistory(result);
      },
      (reason) => {
        if (active)
          setError(projectError(reason, "load project history"));
      },
    );
    return () => {
      active = false;
    };
  }, [retry, scan]);

  async function run(label: string, task: () => Promise<void>) {
    setBusy(label);
    setError("");
    try {
      await task();
    } catch (reason) {
      setError(projectError(reason, "complete this history action"));
    } finally {
      setBusy("");
    }
  }

  async function saveMilestone(event: FormEvent) {
    event.preventDefault();
    const label = name.trim();
    if (!label) return;
    if (pending.current?.name !== label)
      pending.current = { name: label, id: crypto.randomUUID() };
    const requestId = pending.current.id;
    await run("milestone", async () => {
      const saved = await workspaceRequest<CheckpointSummary>("capture", {
        requestId,
        name: label,
      });
      navigate(recordLink("checkpoint", saved.id));
    });
  }

  const records = history?.checkpoints.filter((entry) => {
    const kind = entry.recordedAt
      ? "state"
      : entry.automatic
        ? "automatic"
        : "milestone";
    return (
      compact ||
      ((filter === "all" || kind === filter) &&
        activityTitle(entry)
          .toLocaleLowerCase()
          .includes(query.trim().toLocaleLowerCase()))
    );
  });
  records?.sort((first, second) => {
    const firstAt = first.recordedAt ?? first.finishedAt ?? first.startedAt;
    const secondAt = second.recordedAt ?? second.finishedAt ?? second.startedAt;
    return secondAt.localeCompare(firstAt);
  });
  const entries = compact ? records?.slice(0, 5) : records;
  const groups = new Map<
    string,
    Array<{ entry: CheckpointSummary; at: string }>
  >();
  for (const entry of entries ?? []) {
    const at = entry.recordedAt ?? entry.finishedAt ?? entry.startedAt;
    const day = projectDay(at);
    const group = groups.get(day);
    if (group) group.push({ entry, at });
    else groups.set(day, [{ entry, at }]);
  }
  return (
    <>
      <Panel
        title={compact ? "Recent changes" : "Project timeline"}
        action={
          compact ? (
            <Link className="text-link" to={routes.history}>
              View history
            </Link>
          ) : (
            <Button
              onClick={() => setMilestone((value) => !value)}
              aria-expanded={milestone}
            >
              Save milestone
            </Button>
          )
        }
      >
        {!compact &&
          milestone &&
          (workspace.scope ? (
            <form
              className="kx-inline-form"
              onSubmit={(event) => void saveMilestone(event)}
            >
              <label>
                Milestone name
                <input
                  autoFocus
                  required
                  maxLength={100}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder="Before checkout launch"
                />
              </label>
              <Button
                variant="primary"
                type="submit"
                disabled={!!busy || !name.trim()}
              >
                {busy === "milestone" ? "Saving…" : "Save project state"}
              </Button>
            </form>
          ) : (
            <div className="kx-callout">
              <p>
                Named milestones use a selected set of sources. Choose those
                sources in Settings first.
              </p>
              <Link className="text-link" to={routes.settings}>
                Choose milestone sources
              </Link>
            </div>
          ))}
        {!compact && (
          <div className="kx-filters">
            <label>
              Search history
              <input
                type="search"
                placeholder="Find a task, page or milestone"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </label>
            <label>
              Show
              <select
                aria-label="Filter history"
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
              >
                <option value="all">All entries</option>
                <option value="automatic">Source changes</option>
                <option value="state">Recorded project states</option>
                <option value="milestone">Manually saved versions</option>
              </select>
            </label>
          </div>
        )}
        {error && (
          <Feedback kind="error">
            <ErrorNotice error={error} />{" "}
            <Button size="small" onClick={() => setRetry((value) => value + 1)}>
              Reload history
            </Button>
          </Feedback>
        )}
        {!history && !error && (
          <Feedback kind="loading">Loading recorded changes…</Feedback>
        )}
        {history && !entries?.length && (
          <Empty
            title={
              history.checkpoints.length
                ? "No matching entries on this page"
                : "No recorded changes yet"
            }
          >
            {history.checkpoints.length
              ? "Adjust the filters or load older entries."
              : "New Jira and Confluence versions will appear here after tracking starts."}
          </Empty>
        )}
        {!!groups.size && (
          <div className="kx-history-groups">
            {[...groups].map(([day, group]) => (
              <section key={day}>
                <h3 className="kx-history-date">{day}</h3>
                <ol className="kx-timeline">
                  {group.map(({ entry, at }) => {
                    const kind = entry.recordedAt
                      ? "Project version"
                      : entry.automatic
                        ? entry.activitySource?.kind === "jira"
                          ? "Jira task version"
                          : entry.activitySource?.kind === "confluence"
                            ? "Confluence page version"
                            : "Source version"
                        : "Milestone";
                    const Icon = entry.recordedAt
                      ? Layers3
                      : entry.automatic
                        ? entry.activitySource?.kind === "jira"
                          ? SquareCheck
                          : FileText
                        : History;
                    return (
                      <li key={entry.id}>
                        <div className="kx-timeline-icon">
                          <Icon size={16} aria-hidden="true" />
                        </div>
                        <div className="kx-row-body">
                          <Link
                            className="kx-row-title"
                            to={recordLink("checkpoint", entry.id)}
                          >
                            {activityTitle(entry)}
                          </Link>
                          <div className="kx-meta">
                            <time dateTime={at}>{projectTime(at)}</time>
                            {!entry.automatic && (
                              <span>
                                {countLabel(entry.sourceCount, "source")}
                              </span>
                            )}
                            <Status
                              tone={
                                entry.finishedAt
                                  ? entry.recordedAt
                                    ? "info"
                                    : "neutral"
                                  : "warning"
                              }
                            >
                              {entry.finishedAt ? kind : "Save incomplete"}
                            </Status>
                          </div>
                        </div>
                        {!compact && entry.automatic && entry.finishedAt && (
                          <Button
                            size="small"
                            disabled={!!busy}
                            onClick={() =>
                              void run(entry.id, async () => {
                                const result =
                                  await workspaceRequest<CheckpointSummary>(
                                    "openProjectState",
                                    { captureId: entry.id },
                                  );
                                navigate(recordLink("checkpoint", result.id));
                              })
                            }
                          >
                            {busy === entry.id
                              ? "Opening…"
                              : "View project at this time"}
                          </Button>
                        )}
                      </li>
                    );
                  })}
                </ol>
              </section>
            ))}
          </div>
        )}
        {!compact && history?.next && (
          <Button
            disabled={!!busy}
            onClick={() =>
              void run("older", async () => {
                const page = await workspaceRequest<HistoryPage>(
                  "checkpointHistory",
                  { cursor: history.next },
                );
                setHistory({
                  checkpoints: [...history.checkpoints, ...page.checkpoints],
                  next: page.next,
                });
              })
            }
          >
            {busy === "older" ? "Loading…" : "Load older entries"}
          </Button>
        )}
      </Panel>
      {!compact && (
        <details className="kx-disclosure">
          <summary>Find a past project decision</summary>
          <WorkspaceDecisionSearch
            onOpen={(id) => navigate(recordLink("publication", id))}
            onBranch={async (id) => navigate(recordLink("branch", id))}
          />
        </details>
      )}
    </>
  );
}

function PublicationStatus({ steps }: { steps?: PublicationStep["status"][] }) {
  if (!steps?.length) return <Status>Publication</Status>;
  if (steps.includes("verification_required"))
    return <Status tone="warning">Needs verification</Status>;
  if (steps.includes("source_changed"))
    return <Status tone="warning">Review again</Status>;
  if (steps.includes("pending"))
    return <Status tone="info">Awaiting publication</Status>;
  return <Status tone="success">Verified</Status>;
}

type ReviewAttention = {
  proposals: Array<{
    id: string;
    name: string;
    createdAt: string;
    held?: number;
  }>;
  publications: WorkspaceSummary["publications"];
};

export function useReviewAttention(reviewPage: string | null, enabled = true) {
  const [data, setData] = useState<ReviewAttention>();
  const [failure, setFailure] = useState<UiError>();
  const [request, retry] = useState(0);
  const loaded = !!data;
  const lastRequest = useRef(request);
  useEffect(() => {
    if (!runtime.connected || !enabled) return;
    // Each check reads several workspace records. Other tabs reuse the last
    // result; Overview, Reviews and an explicit refresh read it again.
    const refreshed = lastRequest.current !== request;
    lastRequest.current = request;
    if (reviewPage === null && loaded && !refreshed) return;
    let active = true;
    setFailure(undefined);
    workspaceRequest<ReviewAttention>("attention").then(
      (result) => {
        if (active) setData(result);
      },
      (error) => {
        if (active) setFailure(projectError(error, "check recent proposals and publications"));
      },
    );
    return () => {
      active = false;
    };
  }, [request, reviewPage, enabled]);
  const approved = new Set(
    data?.publications.map(({ proposalId }) => proposalId),
  );
  const proposals =
    data?.proposals.filter(({ id, held }) => held || !approved.has(id)) ?? [];
  const publications =
    data?.publications.filter(({ steps }) =>
      steps?.some(
        (status) => status !== "applied" && status !== "already_present",
      ),
    ) ?? [];
  return {
    data,
    failure,
    proposals,
    publications,
    refresh: () => retry((value) => value + 1),
  };
}

type ReviewAttentionState = ReturnType<typeof useReviewAttention>;

function OutstandingDecisions({
  attention: { data, failure, proposals, publications, refresh },
}: {
  attention: ReviewAttentionState;
}) {
  return (
    <Panel title="Outstanding decisions">
      {failure ? (
        <Feedback kind="error">
          <ErrorNotice error={failure} />
          <Button size="small" onClick={refresh}>
            Try again
          </Button>
        </Feedback>
      ) : !data ? (
        <Feedback kind="loading">Checking proposals and publications…</Feedback>
      ) : !proposals.length && !publications.length ? (
        <Empty
          title="No outstanding items in recent reviews"
          action={
            <ActionLink to={routes.agents + "&task=new"}>
              New agent task
            </ActionLink>
          }
        >
          Submitted proposals and changes that need attention will appear here.
        </Empty>
      ) : (
        <>
          {!!proposals.length && (
            <>
              <h3>Proposals and held edits</h3>
              <ul className="kx-list" aria-label="Proposals and held edits">
                {proposals.slice(0, 4).map((entry) => (
                  <li key={entry.id}>
                    <Link
                      className="kx-row-title"
                      to={recordLink("proposal", entry.id)}
                    >
                      {entry.name}
                    </Link>
                    {entry.held ? (
                      <Status tone="warning">
                        {countLabel(
                          entry.held,
                          "edit on hold",
                          "edits on hold",
                        )}
                      </Status>
                    ) : (
                      <Status tone="info">Awaiting approval</Status>
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}
          {!!publications.length && (
            <>
              <h3>Publications to finish</h3>
              <ul className="kx-list" aria-label="Publications to finish">
                {publications.slice(0, 4).map((entry) => (
                  <li key={entry.id}>
                    <div className="kx-row-body">
                      <Link
                        className="kx-row-title"
                        to={recordLink("publication", entry.id)}
                      >
                        {data.proposals.find(
                          ({ id }) => id === entry.proposalId,
                        )?.name ?? "Publication"}
                      </Link>
                      <time className="kx-meta" dateTime={entry.approvedAt}>
                        {projectDate(entry.approvedAt)}
                      </time>
                    </div>
                    <PublicationStatus steps={entry.steps} />
                  </li>
                ))}
              </ul>
            </>
          )}
        </>
      )}
    </Panel>
  );
}

function ReviewList({ workspace }: { workspace: WorkspaceSummary }) {
  const approved = new Set(
    workspace.publications.map(({ proposalId }) => proposalId),
  );
  return (
    <Panel title="Proposals">
      {workspace.proposals.length ? (
        <ul className="kx-list">
          {workspace.proposals.map((entry) => (
            <li key={entry.id}>
              <Link
                className="kx-row-title"
                to={recordLink("proposal", entry.id)}
              >
                {entry.name}
              </Link>
              <div className="kx-meta">
                <time dateTime={entry.createdAt}>
                  {projectDate(entry.createdAt)}
                </time>
                <Status tone={approved.has(entry.id) ? "neutral" : "info"}>
                  {approved.has(entry.id) ? "Approval recorded" : "Submitted"}
                </Status>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <Empty title="No proposals yet">
          Submit a branch for review to see it here.
        </Empty>
      )}
    </Panel>
  );
}

function HelpView() {
  return (
    <>
      <PageTitle
        title="Help"
        description="Learn how to review agent work when project requirements change."
      />
      <Panel title="Try a checkout review">
        <p>
          Follow a short example. A sign-in requirement changes after an agent
          drafts two edits. Keep the retry check and repair the outdated title.
        </p>
        <ActionLink primary to="/jira?example=guided">
          Start guided example
        </ActionLink>
        <p className="kx-meta">Runs in your browser using sample data.</p>
      </Panel>
      <details className="kx-disclosure">
        <summary>More examples</summary>
        <div className="kx-actions">
          <Link className="text-link" to="/jira?example=checkout">
            Detailed checkout example
          </Link>
          <Link className="text-link" to="/jira?view=practice">
            Practice with test Jira records
          </Link>
          <Link className="text-link" to="/attention">
            Sample workspace
          </Link>
        </div>
      </details>
    </>
  );
}

function ClassicTicketTools() {
  const [open, setOpen] = useState(false);
  const links = [
    ["branches", "Branch inbox"],
    ["plans", "Plans to review"],
    ["decisions", "Find a decision"],
    ["compare-decision", "Compare decision options"],
    ["attention", "Review priorities"],
  ] as const;
  return (
    <details
      className="kx-disclosure"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>Classic ticket tools</summary>
      <p>Earlier ticket-by-ticket tools. Kept for teams that already use them.</p>
      <ul className="kx-list">
        {links.map(([view, label]) => (
          <li key={view}>
            <Link className="kx-row-title" to={"/jira?view=" + view}>
              {label}
            </Link>
          </li>
        ))}
      </ul>
      {open && <JiraTaskPicker title="Jira checkpoints" />}
    </details>
  );
}

export function ProjectSections({
  section,
  attention,
  exampleWorkKept,
}: {
  section: ProjectSection;
  attention: ReviewAttentionState;
  exampleWorkKept?: ExampleWorkKept;
}) {
  if (section === "help") return <HelpView />;
  return <ConnectedSection key={section} section={section} attention={attention} exampleWorkKept={exampleWorkKept} />;
}

function AgentTaskPicker({ branches }: { branches: Branch[] }) {
  const [search, setSearch] = useSearchParams();
  const [branchId, setBranchId] = useState("");
  const selecting = search.get("task") === "new";
  const selected = branches.find((branch) => branch.id === branchId);
  return (
    <Panel
      title={
        <>
          <Bot size={19} aria-hidden="true" /> Prepare a task
        </>
      }
    >
      {!selecting ? (
        <Button
          variant="primary"
          onClick={() => setSearch({ view: "agents", task: "new" })}
        >
          New agent task
        </Button>
      ) : branches.length ? (
        <>
          <label className="live-select kx-source-select">
            Branch
            <select
              autoFocus
              value={branchId}
              onChange={(event) => setBranchId(event.target.value)}
            >
              <option value="">Choose a branch</option>
              {branches.map((branch) => (
                <option key={branch.id} value={branch.id}>
                  {branch.name}
                </option>
              ))}
            </select>
          </label>
          {selected && (
            <ActionLink
              primary
              to={recordLink("branch", selected.id) + "&action=agent"}
            >
              Describe the task
            </ActionLink>
          )}
        </>
      ) : (
        <Empty
          title="Create a branch first"
          action={
            <ActionLink primary to={routes.history}>
              Open History
            </ActionLink>
          }
        >
          Choose a starting version for Codex in History.
        </Empty>
      )}
    </Panel>
  );
}

function ConnectedSection({
  section,
  attention,
  exampleWorkKept,
}: {
  section: Exclude<ProjectSection, "help">;
  attention: ReviewAttentionState;
  exampleWorkKept?: ExampleWorkKept;
}) {
  const { data: workspace, error, retry } = useWorkspace();
  const [scan, setScan] = useState<string>();
  if (error)
    return (
      <Feedback kind="error">
        <ErrorNotice error={error} /> <Button onClick={retry}>Reload project</Button>
      </Feedback>
    );
  if (!workspace)
    return (
      <Feedback kind="loading">
        Loading {section === "overview" ? "project overview" : "project data"}…
      </Feedback>
    );

  if (section === "overview")
    return (
      <>
        <PageTitle
          title="Overview"
          description="See recent project versions and reviews that need your attention."
          actions={<ActionLink to={routes.reviews}>Open reviews</ActionLink>}
        />
        <Tracking canManage={workspace.canManage} compact setScan={setScan} />
        <div className="kx-columns">
          <div>
            <OutstandingDecisions attention={attention} />
            {exampleWorkKept && (
              <Panel title="Work kept" action={<Status>Example only</Status>}>
                <p>
                  {countLabel(exampleWorkKept.kept, "edit kept")} · {countLabel(exampleWorkKept.fixed, "edit fixed")}
                </p>
              </Panel>
            )}
          </div>
          <HistoryView workspace={workspace} compact scan={scan} />
        </div>
      </>
    );

  if (section === "history")
    return (
      <>
        <PageTitle
          title="History"
          description="Open a recorded point in time, compare sources, or name a milestone."
        />
        <HistoryView workspace={workspace} />
      </>
    );

  if (section === "project-branches")
    return (
      <>
        <PageTitle
          title="Branches"
          description="Draft changes from a saved project state before sending them for review."
          actions={
            <ActionLink to={routes.history}>Choose a starting state</ActionLink>
          }
        />
        <Panel title="Project branches">
          {workspace.branches.length ? (
            <ul className="kx-list">
              {workspace.branches.map((branch) => {
                const base = workspace.checkpoints.find(
                  (entry) => entry.id === branch.checkpointId,
                );
                return (
                  <li key={branch.id}>
                    <GitBranch size={17} aria-hidden="true" />
                    <div className="kx-row-body">
                      <Link
                        className="kx-row-title"
                        to={recordLink("branch", branch.id)}
                      >
                        {branch.name}
                      </Link>
                      <div className="kx-meta">
                        <span>{base?.name ?? "Saved project state"}</span>
                        <span>
                          {branch.revision
                            ? "Draft saved"
                            : "No saved edits"}
                        </span>
                        <time dateTime={branch.createdAt}>
                          {projectDate(branch.createdAt)}
                        </time>
                      </div>
                    </div>
                    {branch.repair ? (
                      <Status tone="warning">Restricted repair</Status>
                    ) : branch.reversalOf ? (
                      <Status tone="warning">Reversal draft</Status>
                    ) : workspace.proposals.some(
                        (proposal) => proposal.branchId === branch.id,
                      ) ? (
                      <Status tone="info">Proposal submitted</Status>
                    ) : branch.revision > 0 ? (
                      <Status>Draft saved</Status>
                    ) : (
                      <Status>New branch</Status>
                    )}
                  </li>
                );
              })}
            </ul>
          ) : (
            <Empty title="Start from a saved state">
              Open History to pick a starting point for your first branch.
            </Empty>
          )}
        </Panel>
      </>
    );

  if (section === "agents")
    return (
      <>
        <PageTitle
          title="Agents"
          description="Give Codex a task and the saved project sources it needs."
        />
        <div className="kx-columns">
          <AgentTaskPicker branches={workspace.branches} />
          <ConnectionPanel />
        </div>
        <Panel title="Agent tasks">
          {workspace.runs.length ? (
            <ul className="kx-list">
              {workspace.runs.map((run) => {
                const proposal = workspace.proposals.find(
                  (entry) => entry.runId === run.id,
                );
                return (
                  <li key={run.id}>
                    <div className="kx-row-body">
                      <Link
                        className="kx-row-title"
                        to={recordLink("session", run.id)}
                      >
                        {workspace.branches.find(
                          (branch) => branch.id === run.branchId,
                        )?.name ?? "Codex task"}
                      </Link>
                      <time className="kx-meta" dateTime={run.createdAt}>
                        {projectDate(run.createdAt)}
                      </time>
                    </div>
                    {proposal ? (
                      <Link
                        className="text-link"
                        to={recordLink("proposal", proposal.id)}
                      >
                        Open submitted proposal
                      </Link>
                    ) : (
                      <Status>Task prepared</Status>
                    )}
                  </li>
                );
              })}
            </ul>
          ) : (
            <Empty title="No agent tasks yet">
              Prepare a task from a branch to see it here.
            </Empty>
          )}
        </Panel>
      </>
    );

  if (section === "project-reviews")
    return (
      <>
        <PageTitle
          title="Reviews"
          description="Review proposed edits, revise held changes, and verify what was published."
        />
        <ReviewList workspace={workspace} />
        <Panel title="Publication history">
          {workspace.publications.length ? (
            <ul className="kx-list">
              {workspace.publications.map((entry) => (
                <li key={entry.id}>
                  <div className="kx-row-body">
                    <Link
                      className="kx-row-title"
                      to={recordLink("publication", entry.id)}
                    >
                      {workspace.proposals.find(
                        (proposal) => proposal.id === entry.proposalId,
                      )?.name ?? "Publication"}
                    </Link>
                    <time className="kx-meta" dateTime={entry.approvedAt}>
                      {projectDate(entry.approvedAt)}
                    </time>
                  </div>
                  <PublicationStatus steps={entry.steps} />
                </li>
              ))}
            </ul>
          ) : (
            <Empty title="No publications yet">
              Approved edits appear here with their publication status.
            </Empty>
          )}
        </Panel>
      </>
    );
  return (
    <>
      <PageTitle
        title="Settings"
        description="Manage tracking, project sources, and how your team uses Kinlet."
      />
      <Tracking canManage={workspace.canManage} />
      <ConnectionPanel />
      <Panel title="Access">
        <p>
          {workspace.canManage
            ? "You can manage settings for this Jira project."
            : "A Jira project administrator can manage tracking and shared settings."}
        </p>
        <p className="kx-meta">
          Source access still follows Jira and Confluence permissions.
        </p>
      </Panel>
      <LiveWorkspace settingsOnly />
      <ClassicTicketTools />
    </>
  );
}

function ConnectionPanel() {
  return (
    <Panel
      title={
        <>
          <Waypoints size={18} aria-hidden="true" /> Agent connections
        </>
      }
    >
      <p>Connect Kinlet to Codex through Atlassian MCP.</p>
      <details className="kx-disclosure">
        <summary>Set up MCP</summary>
        <ol className="kx-steps">
          <li>
            Add Kinlet’s MCP server using the URL supplied by your Jira
            administrator.
          </li>
          <li>
            In Atlassian’s consent screen select the site for{" "}
            {runtime.projectKey ?? "this project"}.
          </li>
        </ol>
        <a
          className="text-link"
          href="https://developer.atlassian.com/platform/forge/manifest-reference/modules/rovo-mcp/#connect-tools-to-third-party-ai-clients-preview"
          target="_blank"
          rel="noreferrer"
        >
          Atlassian MCP setup <ArrowUpRight size={14} aria-hidden="true" />
        </a>
        <p className="kx-meta">
          Rovo can read saved Kinlet decisions through its Jira agent.
        </p>
      </details>
    </Panel>
  );
}
