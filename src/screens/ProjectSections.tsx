import type { ExampleWorkKept } from "../data/guided-checkout";
import type { Failure } from "../domain/workspace-errors";
import { ErrorNotice, failureNotice, projectError, type UiError } from "../components/ErrorNotice";
import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  ArrowRight,
  Bot,
  Clock3,
  Copy,
  FileText,
  GitBranch,
  History,
  Layers3,
  SquareCheck,
} from "lucide-react";
import { Link, useNavigate } from "react-router-dom";
import { Button, PageTitle, ProviderIcon } from "../components/ui";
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
import { codexInstructions, WorkspaceDecisionSearch } from "../components/WorkspaceWork";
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
  mcpAddress?: string;
  workKept: { reviewed: number; published: number; fixed: number };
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
    done?: boolean;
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

function useTracking() {
  const [status, setStatus] = useState<TrackingStatus>();
  const [error, setError] = useState<UiError | string>("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const initial =
    status?.enabled && !status.lastSuccessfulSync && !status.syncFailure;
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
    if (!status && !error && !busy) void check();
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
      if (action === "disableTracking")
        setNotice(
          "Automatic tracking is off. Saved history is still available.",
        );
      return true;
    } catch (reason) {
      const task =
        action === "enableTracking" ? "start tracking" :
        action === "disableTracking" ? "stop tracking" : "check for changes";
      setError(projectError(reason, task));
      return false;
    } finally {
      setBusy(false);
    }
  }
  return { status, initial, error, notice, busy, act };
}

function Tracking({ canManage }: { canManage: boolean }) {
  const { status, initial, error, notice, busy, act } = useTracking();
  const [confirmStop, setConfirmStop] = useState(false);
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
    <Panel title="Automatic tracking" action={badge}>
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
          {status?.phase ? " · " + phaseLabels[status.phase] : ""}. Saved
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
      <p className="kx-meta">
        Tracking checks tasks in this Jira project, pages in the matching
        Confluence space, and other selected pages, subject to source access
        and supported changes.
      </p>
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
        {canManage && status?.enabled && (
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
              onClick={async () => {
                if (await act("disableTracking")) setConfirmStop(false);
              }}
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
  workspace?: WorkspaceSummary;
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
          (workspace?.scope ? (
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
              {compact ? "Try again" : "Reload history"}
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
                            {compact && entry.recordedAt ? "Project version" : activityTitle(entry)}
                          </Link>
                          <div className="kx-meta">
                            <time dateTime={at}>{projectTime(at)}</time>
                            {!entry.automatic && (
                              <span>
                                {countLabel(entry.sourceCount, compact ? "saved item" : "source")}
                              </span>
                            )}
                            {(!compact || !entry.recordedAt || !entry.finishedAt) && (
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
                            )}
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
    ready?: number;
    fromAgent?: boolean;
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

function relativeProjectTime(at: string) {
  const seconds = Math.max(0, (Date.now() - Date.parse(at)) / 1000);
  const [interval, unit] = seconds >= 86_400 ? [86_400, "day"] as const
    : seconds >= 3_600 ? [3_600, "hour"] as const
    : [60, "minute"] as const;
  try {
    return new Intl.RelativeTimeFormat(runtime.locale?.replaceAll("_", "-"), {
      numeric: "auto",
    }).format(-Math.floor(seconds / interval), unit);
  } catch {
    return projectDate(at);
  }
}

function RelativeProjectTime({ at }: { at: string }) {
  return (
    <time dateTime={at} title={projectDate(at)}>{relativeProjectTime(at)}</time>
  );
}

function NeedsYourDecision({
  attention: { data, failure, proposals, publications, refresh },
}: {
  attention: ReviewAttentionState;
}) {
  return (
    <Panel title="Needs your decision">
      {failure ? (
        <Feedback kind="error">
          <ErrorNotice error={failure} />{" "}
          <Button size="small" onClick={refresh}>Try again</Button>
        </Feedback>
      ) : !data ? (
        <Feedback kind="loading">Checking proposals and publications…</Feedback>
      ) : !proposals.length && !publications.length ? (
        <p className="kx-meta">No decisions waiting in recent reviews.</p>
      ) : (
        <ul className="kx-list kx-decision-list" aria-label="Decisions">
          {proposals.map((entry) => (
            <li key={entry.id}>
              <div className="kx-row-body">
                <strong className="kx-row-title">{entry.name}</strong>
                <p className="kx-overview-meta">
                  {entry.ready ? <span>{entry.ready} ready for review</span> : null}
                  {entry.held ? <span>{entry.held} on hold</span> : null}
                  {!entry.ready && !entry.held && <span>Awaiting approval</span>}
                  {entry.fromAgent && <span>Agent proposal</span>}
                  <RelativeProjectTime at={entry.createdAt} />
                </p>
              </div>
              <Link className="button button-small button-secondary"
                aria-label={"Review " + entry.name}
                to={recordLink("proposal", entry.id)}>
                Review
              </Link>
            </li>
          ))}
          {publications.map((entry) => {
            const name = data.proposals.find(({ id }) => id === entry.proposalId)?.name ?? "Publication";
            const verify = entry.steps?.includes("verification_required");
            const changed = entry.steps?.includes("source_changed");
            const action = verify ? "Verify" : changed ? "Review" : "Publish";
            return (
              <li key={entry.id}>
                <div className="kx-row-body">
                  <strong className="kx-row-title">{name}</strong>
                  <p className="kx-overview-meta">
                    <span>{verify ? "Publication needs verification" : changed
                      ? "Changes need another review" : "Approved, not published yet"}</span>
                    <RelativeProjectTime at={entry.approvedAt} />
                  </p>
                </div>
                <Link className="button button-small button-secondary"
                  aria-label={action + " " + name}
                  to={recordLink("publication", entry.id)}>
                  {action}
                </Link>
              </li>
            );
          })}
        </ul>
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

function NewAgentTask({
  branches,
  onPrepared,
}: {
  branches: Branch[];
  onPrepared: () => void;
}) {
  const [branchId, setBranchId] = useState("");
  const [objective, setObjective] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<UiError>();
  const [clipboardTask, setClipboardTask] = useState<string>();
  const [copied, setCopied] = useState(false);
  const pending = useRef<{ input: string; requestId: string; taskId?: string }>(null);
  const branch = branches.find(({ id }) => id === branchId);

  async function prepare(event: FormEvent) {
    event.preventDefault();
    const task = objective.trim();
    if (!branch || !task || busy) return;
    setBusy(true);
    setError(undefined);
    setClipboardTask(undefined);
    setCopied(false);
    const input = JSON.stringify([branch.id, branch.revision, task]);
    if (pending.current?.input !== input)
      pending.current = { input, requestId: crypto.randomUUID() };
    const request = pending.current;
    try {
      if (!request.taskId) {
        const { id } = await workspaceRequest<{ id: string }>("openRun", {
          branchId: branch.id,
          expectedRevision: branch.revision,
          requestId: request.requestId,
          objective: task,
        });
        request.taskId = id;
        onPrepared();
      }
      try {
        await navigator.clipboard.writeText(codexInstructions(request.taskId, task));
        setCopied(true);
        setBranchId("");
        setObjective("");
        pending.current = null;
      } catch {
        setClipboardTask(request.taskId);
      }
    } catch (reason) {
      setError(projectError(reason, "prepare this agent task"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel title="New agent task">
      {branches.length ? (
        <form className="workspace-form" onSubmit={prepare}>
          <label>
            Start from
            <select required disabled={busy} value={branchId}
              onChange={(event) => setBranchId(event.target.value)}>
              <option value="">Choose a branch</option>
              {branches.map(({ id, name }) => (
                <option key={id} value={id}>{name}</option>
              ))}
            </select>
          </label>
          <label>
            What should the agent do?
            <textarea required disabled={busy} maxLength={1000} rows={3}
              placeholder="Draft acceptance checks for payment retry."
              value={objective} onChange={(event) => setObjective(event.target.value)} />
          </label>
          <Button type="submit" variant="primary" disabled={busy || !branch || !objective.trim()}>
            {busy ? "Preparing…" : "Copy instructions for Codex"}
          </Button>
          {error && <Feedback kind="error"><ErrorNotice error={error} /></Feedback>}
          {clipboardTask && (
            <Feedback kind="error">
              Couldn’t copy the instructions.{" "}
              <Link className="text-link" to={recordLink("session", clipboardTask)}>
                Open the agent task
              </Link>{" "}
              to copy them.
            </Feedback>
          )}
          {copied && <Feedback kind="success">Instructions copied. Paste them into Codex.</Feedback>}
        </form>
      ) : (
        <Empty title="Create a branch first" action={<ActionLink primary to={routes.history}>Open History</ActionLink>}>
          Choose a saved version to start from.
        </Empty>
      )}
    </Panel>
  );
}

const overviewSteps = [
  { Icon: History, label: "Save a version" },
  { Icon: GitBranch, label: "Branch from it" },
  { Icon: Bot, label: "Agent proposes cited edits" },
  { Icon: SquareCheck, label: "Approve field by field" },
];

function OverviewTracking({
  tracking: { status, initial, error, busy, act },
  canManage,
}: {
  tracking: ReturnType<typeof useTracking>;
  canManage: boolean;
}) {
  const counts = status?.lastSyncCounts;
  const pageCount = counts ? counts.pages + counts.additional : 0;
  const syncing = "Saving the first versions" +
    (status?.phase ? " · " + phaseLabels[status.phase] : "") + "…";
  const failure = status?.enabled && status.syncFailure
    ? failureNotice(status.syncFailure, "sync this project")
    : undefined;
  if (error || failure) {
    return (
      <div className="kx-overview-tracking">
        <Feedback kind="error">
          <ErrorNotice error={error || failure || ""} />{" "}
          {(error || canManage) && (
            <Button size="small" disabled={busy}
              onClick={() => void act(error ? undefined : "retryTracking")}>
              Try again
            </Button>
          )}{" "}
          <Link className="text-link" to={routes.settings} aria-label="Tracking settings">Settings</Link>
        </Feedback>
      </div>
    );
  }
  return (
    <p className="kx-overview-meta kx-overview-tracking" aria-live="polite">
      <span>{!status ? "Checking tracking status…" : initial ? syncing : !status.enabled
        ? "Tracking off" : counts
        ? "Tracking " + countLabel(counts.issues, "Jira task") +
          (pageCount ? " and " + countLabel(pageCount, "Confluence page") : "")
        : "Tracking on"}</span>
      {status?.enabled && status.lastSuccessfulSync && (
        <span>checked <RelativeProjectTime at={status.lastSuccessfulSync} /></span>
      )}
      <Link className="text-link" to={routes.settings} aria-label="Tracking settings">Settings</Link>
    </p>
  );
}

function ProjectOverview({
  workspace: { data, error, retry },
  attention,
  exampleWorkKept,
}: {
  workspace: ReturnType<typeof useWorkspace>;
  attention: ReviewAttentionState;
  exampleWorkKept?: ExampleWorkKept;
}) {
  const tracking = useTracking();
  const { status, busy, act } = tracking;
  const hasReviews = !!(data?.publications.length || attention.data?.publications.length);
  const newProject = !error && data && status && !status.enabled &&
    !attention.failure && attention.data &&
    !data.proposals.length && !attention.proposals.length && !hasReviews;
  const workKept = data?.workKept;
  const canManage = data?.canManage ?? false;
  const example = !error && data && !hasReviews && exampleWorkKept && (
    <Panel title="Work kept" action={<Status>Example only</Status>}>
      <p>
        {countLabel(exampleWorkKept.kept, "edit kept", "edits kept")} · {countLabel(exampleWorkKept.fixed, "edit fixed", "edits fixed")}
      </p>
    </Panel>
  );

  const loading = !hasReviews && !data?.proposals.length && !attention.proposals.length &&
    !status?.enabled && !error && !tracking.error && !attention.failure &&
    (!data || !status || !attention.data);
  if (loading)
    return <Feedback kind="loading">Loading project overview…</Feedback>;

  if (newProject) {
    return (
      <>
        <section className="kx-panel kx-onboarding">
          <h1>Keep the agent edits that still hold.</h1>
          <p>
            When an AI agent edits your Jira tasks and a requirement changes mid-way,
            Kinlet keeps the edits that are still right and holds the ones that aren't.
          </p>
          <div className="kx-actions">
            <ActionLink primary to="/jira?example=guided">Try the 2-minute example</ActionLink>
            {canManage ? (
              <button className="text-link kx-onboarding-action" disabled={busy}
                onClick={() => void act("enableTracking")}>
                {busy ? "Starting…" : "Turn on tracking for " + (runtime.projectKey ?? "this project")}
                <ArrowRight size={16} aria-hidden="true" />
              </button>
            ) : <span className="kx-meta">A project admin can turn on tracking.</span>}
          </div>
          {tracking.error && <Feedback kind="error"><ErrorNotice error={tracking.error} /></Feedback>}
          <ol className="kx-onboarding-steps">
            {overviewSteps.map(({ Icon, label }) => (
              <li key={label}><Icon size={17} aria-hidden="true" />{label}</li>
            ))}
          </ol>
        </section>
        {example}
      </>
    );
  }

  return (
    <>
      <PageTitle title="Overview" description={
        <OverviewTracking tracking={tracking} canManage={canManage} />
      } />
      <NeedsYourDecision attention={attention} />
      <div className="kx-columns kx-overview-columns">
        {error ? (
          <Panel title="Work kept">
            <Feedback kind="error">
              <ErrorNotice error={error} /> <Button size="small" onClick={retry}>Try again</Button>
            </Feedback>
          </Panel>
        ) : workKept && hasReviews ? (
          <Panel title="Work kept">
            <p className="kx-work-kept-count">
              {countLabel(workKept.reviewed, "edit reviewed", "edits reviewed")}
            </p>
            <p>
              {countLabel(workKept.published, "edit published", "edits published")} · {countLabel(workKept.fixed, "held edit fixed and published", "held edits fixed and published")}
            </p>
            <p className="kx-meta">Recent reviews you can access.</p>
          </Panel>
        ) : example}
        {status || tracking.error ? (
          <HistoryView compact scan={status?.lastSuccessfulSync} />
        ) : (
          <Panel title="Recent changes">
            <Feedback kind="loading">Loading recorded changes…</Feedback>
          </Panel>
        )}
      </div>
    </>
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
  const summary = useWorkspace();
  if (section === "overview")
    return <ProjectOverview workspace={summary} attention={attention} exampleWorkKept={exampleWorkKept} />;

  const { data: workspace, error, retry } = summary;
  if (error)
    return (
      <Feedback kind="error">
        <ErrorNotice error={error} /> <Button onClick={retry}>Reload project</Button>
      </Feedback>
    );
  if (!workspace)
    return <Feedback kind="loading">Loading project data…</Feedback>;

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
          description="Give an agent a saved version of your project. It proposes edits for you to approve."
        />
        <ConnectionPanel address={workspace.mcpAddress} />
        <NewAgentTask branches={workspace.branches} onPrepared={retry} />
        <Panel title="Agent tasks">
          {workspace.runs.length ? (
            <ul className="kx-list">
              {workspace.runs.map((run) => {
                const proposal = workspace.proposals.find(({ runId }) => runId === run.id);
                return (
                  <li key={run.id}>
                    <div className="kx-row-body">
                      <Link className="kx-row-title" to={recordLink("session", run.id)}>
                        {workspace.branches.find(({ id }) => id === run.branchId)?.name ?? "Agent task"}
                      </Link>
                      <p className="kx-overview-meta">
                        <RelativeProjectTime at={run.createdAt} />
                        <Status tone={proposal?.done ? "success" : proposal ? "info" : "neutral"}>
                          {proposal?.done ? "Done" : proposal ? "Proposal ready" : "Waiting for agent"}
                        </Status>
                      </p>
                    </div>
                    {proposal && (
                      <Link className="button button-small button-secondary" to={recordLink("proposal", proposal.id)}>
                        {proposal.done ? "View proposal" : "Review"}
                      </Link>
                    )}
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="kx-meta">No agent tasks yet.</p>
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
      <ConnectionPanel address={workspace.mcpAddress} />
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

function ConnectionPanel({ address }: { address?: string }) {
  const [clipboard, setClipboard] = useState<"copied" | "failed">();
  async function copyAddress() {
    if (!address) return;
    try {
      await navigator.clipboard.writeText(address);
      setClipboard("copied");
    } catch {
      setClipboard("failed");
    }
  }

  return (
    <Panel title="Connect an agent">
      <p>Tested with Codex.</p>
      <ol className="kx-agent-setup">
        <li>
          Ask a site admin to open Atlassian Administration → Apps → Sites → your site
          → Connected apps → Kinlet and turn on the tools.
        </li>
        <li>
          Add this MCP server to your agent.
          {address ? (
            <div className="kx-agent-address">
              <code>{address}</code>
              <Button size="small" onClick={copyAddress}>
                <Copy size={14} aria-hidden="true" /> Copy
              </Button>
            </div>
          ) : (
            <p className="kx-meta">The connection address is unavailable for this installation.</p>
          )}
          {clipboard && <p className="kx-meta" role="status">
            {clipboard === "copied" ? "Address copied." : "Couldn’t copy the address. Select it above to copy it."}
          </p>}
        </li>
        <li>Sign in with Atlassian and choose this site.</li>
      </ol>
      <div className="kx-meta">
        <ProviderIcon provider="Rovo" size={22} />
        <span>Ask Rovo: “What changed since we reviewed NOVA-6?”</span>
      </div>
    </Panel>
  );
}
