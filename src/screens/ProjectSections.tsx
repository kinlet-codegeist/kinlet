import { guidedCheckout, type ExampleWorkKept } from "../data/guided-checkout";
import { historyChangeText } from "../data/history-change";
import { ExampleEdit } from "../components/ExampleEdit";
import type { Failure } from "../domain/workspace-errors";
import { CopyReference, ErrorNotice, failureNotice, projectError, type UiError } from "../components/ErrorNotice";
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Bot,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Copy,
  FileText,
  Flag,
  Layers3,
  SquareCheck,
} from "lucide-react";
import { Link, useSearchParams } from "react-router-dom";
import { Button, Dialog, PageTitle, ProviderIcon } from "../components/ui";
import {
  ActionLink,
  Empty,
  Feedback,
  Panel,
  ProjectRow,
  RequirementChange,
  NativeRecordLink,
  Status,
  projectDate,
  projectShortDate,
  projectDay,
  projectTime,
  countLabel,
  recordLink,
} from "../components/ProjectUI";
import { codexInstructions, WorkspaceRetention } from "../components/WorkspaceWork";
import { JiraTaskPicker } from "../components/JiraReviewHome";
import type {
  AgentTaskVersion,
  ChangedRule,
  CheckpointSummary,
  EditSummary,
  HistoryChange,
  PublicationStep,
  ReviewTemplate,
  Scope,
} from "../domain/workspace";
import { sourceKey } from "../domain/workspace";
import { runtime } from "../platform/runtime";
import { recentTickets } from "../platform/jira-checkpoints";
import { workspaceRequest } from "../platform/workspace";
import { MilestoneDialog } from "../components/MilestoneDialog";
import { CrossProjectImpact, TemplateSettings } from "../components/WorkspaceEvidence";

type WorkspaceSummary = {
  canManage: boolean;
  mcpAddress?: string;
  scope: Scope | null;
  checkpoints: CheckpointSummary[];
  latestAutomaticVersion?: CheckpointSummary;
  /** Agents that picked up a request, newest first. Loaded on the Agents page. */
  agents?: Array<{ name?: string; lastUsedAt: string }>;
  runs: Array<{ id: string; objective?: string; createdAt: string }>;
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
  hidden?: number;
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
  agents: "/jira?view=agents",
  reviews: "/jira?view=project-reviews",
  settings: "/jira?view=settings",
  help: "/jira?view=help",
};
export type ProjectSection =
  | "overview"
  | "history"
  | "agents"
  | "project-reviews"
  | "settings"
  | "classic"
  | "help";

function useWorkspace(includeAgentTasks = false) {
  const [data, setData] = useState<WorkspaceSummary>();
  const [error, setError] = useState<UiError | string>("");
  const [request, retry] = useState(0);
  useEffect(() => {
    let active = true;
    setError("");
    workspaceRequest<WorkspaceSummary>("load", { includeAgentTasks }).then(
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
  }, [request, includeAgentTasks]);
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
  return (
    <Panel title="Tracking">
      <p>Save versions of Jira tasks and Confluence pages as they change.</p>
      {(status || !error) && <TrackingSummary status={status} initial={initial} />}
      {status?.syncFailure && status.enabled && (
        <Feedback kind="error">
          <ErrorNotice error={failureNotice(status.syncFailure, "sync this project")} />
        </Feedback>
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
                variant="danger"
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

function historyKind(entry: CheckpointSummary) {
  return entry.recordedAt ? "version" : entry.automatic ? "change" : "milestone";
}

function historyRowTitle(entry: CheckpointSummary) {
  if (entry.recordedAt) return "Whole project";
  if (!entry.automatic) return entry.name;

  const source = entry.activitySource;
  if (source?.kind === "jira") {
    return [source.taskKey, source.title].filter(Boolean).join(" · ") || "Jira task";
  }
  if (source?.kind === "confluence")
    return source.title ?? "Confluence page";
  return "Task or page";
}

/**
 * Load who made each change after the list is shown. History still works
 * without names when Jira or Confluence can't answer.
 */
function useHistoryChanges(ids: string[]) {
  const [changes, setChanges] = useState<Record<string, HistoryChange>>({});
  const asked = useRef(new Set<string>());
  const key = ids.join(",");
  useEffect(() => {
    const next = key.split(",").filter((id) => id && !asked.current.has(id));
    for (let start = 0; start < next.length; start += 25) {
      const batch = next.slice(start, start + 25);
      batch.forEach((id) => asked.current.add(id));
      workspaceRequest<{ changes: Record<string, HistoryChange> }>("historyChanges", { ids: batch }).then(
        (result) => setChanges((current) => ({ ...current, ...result.changes })),
        () => {},
      );
    }
  }, [key]);
  return changes;
}

function HistoryRow({ entry, at, compact, change }: {
  entry: CheckpointSummary;
  at: string;
  compact: boolean;
  change?: HistoryChange;
}) {
  const kind = historyKind(entry);
  const changeText = kind === "version"
    ? "Everything Kinlet had saved at this time"
    : change && historyChangeText(change, entry.activitySource?.kind ?? "jira");
  // Tracking can save a task long after its last change.
  const earlier = change && Date.parse(at) - Date.parse(change.at) > 10 * 60_000;
  const title = historyRowTitle(entry);
  const Icon = kind === "version" ? Layers3
    : kind === "milestone" ? Flag
    : entry.activitySource?.kind === "jira" ? SquareCheck : FileText;
  const action = kind === "version" ? "View this version"
    : kind === "change" ? "Compare" : "View snapshot";
  return (
    <ProjectRow
      className="kx-history-row"
      to={recordLink("checkpoint", entry.id)}
      label={kind === "version" ? action + " from " + projectDate(at) : action + " · " + title}
      action={action}
      iconOnly
    >
      <span className="kx-timeline-icon"><Icon size={16} aria-hidden="true" /></span>
      <div className="kx-history-body">
      <div className="kx-history-summary kx-overview-meta">
        {compact ? (
          <div className="kx-recent-title">
            <strong className="kx-row-title" title={title}>{title}</strong>
            <time dateTime={at}>{projectTime(at)}</time>
          </div>
        ) : <strong className="kx-row-title">{title}</strong>}
        {(kind === "version" || (kind === "milestone" && !compact)) && (
          <span>{countLabel(entry.sourceCount, "task or page", "tasks and pages")}</span>
        )}
        {!compact && kind === "change" && (
          <span>{entry.activitySource?.kind === "confluence" ? "Confluence page" : "Jira task"}</span>
        )}
        {!compact && <time dateTime={at}>{projectTime(at)}</time>}
        {!entry.finishedAt && <Status tone="warning">Save incomplete</Status>}
      </div>
      {changeText && (
        <p className="kx-history-who">
          {change?.kinlet?.fromAgent && <Bot size={14} aria-hidden="true" />}
          <span>{changeText}{change && earlier && <> on {projectDay(change.at)}</>}</span>
        </p>
      )}
      </div>
    </ProjectRow>
  );
}

function HistoryView({
  workspace,
  compact = false,
  toggle,
  scan,
}: {
  workspace?: WorkspaceSummary;
  compact?: boolean;
  scan?: string;
  toggle?: ReactNode;
}) {
  const [history, setHistory] = useState<HistoryPage>();
  const [error, setError] = useState<UiError | string>("");
  const [busy, setBusy] = useState("");
  const [filter, setFilter] = useState("all");
  const [query, setQuery] = useState("");
  const [milestone, setMilestone] = useState(false);
  const [savedMilestone, setSavedMilestone] = useState("");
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

  const searchText = query.trim().toLocaleLowerCase();
  const records = history?.checkpoints.filter((entry) =>
    compact ? !entry.recordedAt :
    ((filter === "all" || historyKind(entry) === filter) &&
      [historyRowTitle(entry), activityTitle(entry)].some(
        (title) => title.toLocaleLowerCase().includes(searchText),
      )),
  );
  records?.sort((first, second) => {
    const firstAt = first.recordedAt ?? first.finishedAt ?? first.startedAt;
    const secondAt = second.recordedAt ?? second.finishedAt ?? second.startedAt;
    return secondAt.localeCompare(firstAt);
  });
  const entries = compact ? records?.slice(0, 5) : records;
  const changes = useHistoryChanges(
    (entries ?? []).filter((entry) => !entry.recordedAt).map(({ id }) => id),
  );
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
      {!compact && <PageTitle
        title="History"
        description="Kinlet saves a copy of each task and page when it's new or changes. Open a copy to see what's different now."
        actions={workspace?.canManage ? (
          <Button onClick={() => setMilestone(true)} aria-haspopup="dialog">Save snapshot</Button>
        ) : <span className="kx-meta">A project or Jira admin can save snapshots.</span>}
      />}
      {milestone && workspace?.canManage && (
        <MilestoneDialog onClose={() => setMilestone(false)} onSaved={(saved) => {
          setMilestone(false);
          setSavedMilestone(saved.name);
          setQuery("");
          setFilter("milestone");
          setRetry((value) => value + 1);
        }} />
      )}
      {savedMilestone && (
        <Feedback kind="success">
          “{savedMilestone}” is saved. You'll find your snapshots in this list.{" "}
          <Button size="small" onClick={() => { setSavedMilestone(""); setFilter("all"); }}>Show all history</Button>
        </Feedback>
      )}
      <Panel
        title={compact ? "Recent activity" : undefined}
        className={compact ? "kx-recent-activity" : undefined}
        action={compact ? (
          <div className="kx-actions">
            <Link className="text-link" to={routes.history}>View history</Link>
            {toggle}
          </div>
        ) : undefined}
      >
        {!compact && (
          <div className="kx-filters">
            <label>
              Search history
              <input type="search" placeholder="Find a task, page or snapshot" maxLength={200}
                value={query} onChange={(event) => setQuery(event.target.value)} />
            </label>
            <label>
              Show
              <select aria-label="Show" value={filter} onChange={(event) => { setFilter(event.target.value); setSavedMilestone(""); }}>
                <option value="all">Everything</option>
                <option value="version">Whole project</option>
                <option value="change">Single tasks and pages</option>
                <option value="milestone">Snapshots</option>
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
          <Feedback kind="loading">Loading saved versions…</Feedback>
        )}
        {history && !entries?.length && (
          <Empty
            title={
              compact ? "No recent activity" : history.checkpoints.length
                ? "No matching entries on this page"
                : "No saved changes yet"
            }
          >
            {!history.checkpoints.length
              ? "Kinlet saves your tasks and pages here when they're new or change."
              : compact ? "Open History to see older versions."
              : "Adjust the filters or load older entries."}
          </Empty>
        )}
        {!!groups.size && (
          <div className="kx-history-groups">
            {[...groups].map(([day, group]) => (
              <section key={day}>
                <h3 className="kx-history-date">{day}</h3>
                <ol className="kx-timeline">
                  {group.map(({ entry, at }) => (
                    <HistoryRow key={entry.id} entry={entry} at={at} compact={compact} change={changes[entry.id]} />
                  ))}
                </ol>
              </section>
            ))}
          </div>
        )}
        {!!history?.hidden && (
          <p className="kx-meta">{history.hidden} changes to tasks or pages you can't open are hidden.</p>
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
                  hidden: (history.hidden ?? 0) + (page.hidden ?? 0),
                  next: page.next,
                });
              })
            }
          >
            {busy === "older" ? "Loading…" : "Load older entries"}
          </Button>
        )}
      </Panel>

    </>
  );
}

type ReviewAttention = {
  edits: EditSummary;
  changedRules: ChangedRule[];
  proposals: Array<{
    id: string;
    name: string;
    createdAt: string;
    held?: number;
    ready?: number;
    conflicts?: number;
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
        if (active) {
          const issue = projectError(error, "load reviews");
          setFailure({ ...issue, message: "Couldn't load reviews." });
        }
      },
    );
    return () => {
      active = false;
    };
  }, [request, reviewPage, enabled]);
  return {
    data,
    failure,
    decisions: pendingDecisions(data),
    refresh: () => retry((value) => value + 1),
  };
}

type DecisionRow = {
  id: string;
  name: string;
  at: string;
  fromAgent?: boolean;
  to: string;
  action: string;
  /** The approval reason, shown when a search matched it. */
  reason?: string;
  statuses: Array<{ text: string; tone: "info" | "success" | "warning" }>;
};

function pendingDecisions(data: ReviewAttention | undefined): DecisionRow[] {
  if (!data) return [];
  const reviewed = new Set(data.publications.map(({ proposalId }) => proposalId));
  const proposals = new Map(data.proposals.map((proposal) => [proposal.id, proposal]));
  const receipts = new Map<string, WorkspaceSummary["publications"][number]>();
  // The server returns the newest receipts first. Prioritize checking a
  // possibly completed write, then an edit that can still be published.
  const priority = (steps: PublicationStep["status"][] | undefined) =>
    steps?.includes("verification_required") ? 2 : steps?.includes("pending") ? 1 : 0;
  for (const receipt of data.publications) {
    if (!receipt.steps?.some((status) => status !== "applied" && status !== "already_present")) continue;
    const key = receipt.proposalId ?? receipt.id;
    const current = receipts.get(key);
    if (!current || priority(receipt.steps) > priority(current.steps)) receipts.set(key, receipt);
  }

  const ids = new Set([
    ...data.proposals.filter(({ id, held }) => held || !reviewed.has(id)).map(({ id }) => id),
    ...receipts.keys(),
  ]);
  return [...ids].map((id) => {
    const proposal = proposals.get(id);
    const receipt = receipts.get(id);
    const states: DecisionRow["statuses"] = [];
    if (!receipt && (proposal?.ready || (!proposal?.held && !proposal?.conflicts)))
      states.push({ text: proposal?.ready ? proposal.ready + " ready for review" : "Ready for review", tone: "success" });
    if (proposal?.held) states.push({ text: "On hold", tone: "warning" });
    if (proposal?.conflicts) states.push({ text: "Changed in Jira", tone: "warning" });
    const next = priority(receipt?.steps);
    if (receipt) states.push({
      text: next === 2 ? "Check Jira" : next === 1 ? "Approved, not published yet" : "Needs another review",
      tone: next === 1 ? "info" : "warning",
    });
    return {
      id,
      name: proposal?.name ?? "Approved edits",
      at: proposal?.createdAt ?? receipt!.approvedAt,
      fromAgent: proposal && Boolean(proposal.fromAgent),
      to: receipt ? recordLink("publication", receipt.id) : recordLink("proposal", id),
      action: next === 2 ? "Check Jira" : next === 1 ? "Publish" : "Review",
      statuses: states,
    };
  });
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

function DecisionList({ rows, label }: { rows: DecisionRow[]; label?: string }) {
  return (
    <ul className="kx-list" aria-label={label}>
      {rows.map(({ id, name, at, fromAgent, to, action, reason, statuses }) => (
        <ProjectRow key={id} to={to} action={action} label={action + " " + name} iconOnly>
          <div className="kx-row-body">
            <strong className="kx-row-title">{name}</strong>
            <p className="kx-overview-meta">
              {fromAgent !== undefined && <span>{fromAgent ? "From an agent" : "From a person"}</span>}
              <RelativeProjectTime at={at} />
              {statuses.map(({ text, tone }) => <Status key={text} tone={tone}>{text}</Status>)}
            </p>
            {reason && <p className="kx-row-reason">Approved because: “{reason}”</p>}
          </div>
        </ProjectRow>
      ))}
    </ul>
  );
}

/** Let someone hide an Overview card. The choice is kept in their browser. */
function useHideable(card: string, label: string) {
  const key = "kinlet:hide-" + card;
  const [hidden, setHidden] = useState(() => {
    try {
      return localStorage.getItem(key) === "1";
    } catch {
      return false;
    }
  });
  const [used, setUsed] = useState(false);
  const toggle = (
    // Some cards replace this button when they open or close, so keep keyboard focus on it.
    <Button size="icon" variant="ghost" autoFocus={used} aria-expanded={!hidden}
      aria-label={(hidden ? "Show " : "Hide ") + label}
      onClick={() => {
        setUsed(true);
        setHidden(!hidden);
        try {
          if (hidden) localStorage.removeItem(key);
          else localStorage.setItem(key, "1");
        } catch {
          // Without browser storage, the choice lasts until the page closes.
        }
      }}>
      {hidden ? <ChevronDown size={18} aria-hidden="true" /> : <ChevronUp size={18} aria-hidden="true" />}
    </Button>
  );
  return { hidden, toggle };
}

const editStates = [
  { key: "published", label: "published" },
  { key: "waiting", label: "pending" },
  { key: "held", label: "on hold" },
  { key: "leftOut", label: "left out" },
] as const;

function editTotal(edits: EditSummary) {
  return editStates.reduce((total, { key }) => total + edits[key], 0);
}

function EditsSoFar({ edits, explainHold }: { edits: EditSummary; explainHold: boolean }) {
  const { hidden, toggle } = useHideable("edits", "suggested edits");
  const title = "Suggested edits";
  if (hidden) return <Panel title={title} action={toggle} className="kx-edits">{null}</Panel>;
  const states = editStates.filter(({ key }) => edits[key] > 0);
  return (
    <Panel title={title} action={toggle} className="kx-edits">
      {/* The list below gives the same numbers in words. */}
      <div className="kx-edits-bar" aria-hidden="true">
        {states.map(({ key }) => (
          <span key={key} className={"kx-edits-" + key} style={{ flexGrow: edits[key] }} />
        ))}
      </div>
      <ul className="kx-edits-legend">
        {states.map(({ key, label }) => (
          <li key={key}>
            <strong>{edits[key]}</strong>{" "}
            <span><span className={"kx-edits-key kx-edits-" + key} aria-hidden="true" />{label}</span>
          </li>
        ))}
      </ul>
      {edits.held > 0 && explainHold && (
        <p className="kx-meta">An edit goes on hold when its requirement changes or can't be checked.</p>
      )}
      {edits.recentOnly && <p className="kx-meta">Counts the 25 newest suggestions.</p>}
    </Panel>
  );
}

const rulesPerPage = 3;

function ChangedRules({ rules }: { rules: ChangedRule[] }) {
  const { hidden, toggle } = useHideable("rules", "changed requirements");
  const [page, setPage] = useState(0);
  const lastPage = Math.ceil(rules.length / rulesPerPage) - 1;
  const start = Math.min(page, lastPage) * rulesPerPage;
  const shown = rules.slice(start, start + rulesPerPage);
  return (
    <Panel title="Changed requirements" action={toggle}>
      {hidden ? null : (
        <>
          <p className="kx-meta">Edits based on these are on hold until you review them.</p>
          <ul className="kx-list">
            {shown.map((rule) => <ChangedRuleRow key={sourceKey(rule.source) + rule.before} rule={rule} />)}
          </ul>
          {lastPage > 0 && (
            <nav className="kx-pages" aria-label="Changed requirements">
              <Button size="small" disabled={start === 0} aria-label="Previous requirements"
                onClick={() => setPage(start / rulesPerPage - 1)}>
                <ChevronLeft size={16} aria-hidden="true" />
              </Button>
              <span aria-live="polite">{start + 1}–{start + shown.length} of {rules.length}</span>
              <Button size="small" disabled={start + rulesPerPage >= rules.length} aria-label="Next requirements"
                onClick={() => setPage(start / rulesPerPage + 1)}>
                <ChevronRight size={16} aria-hidden="true" />
              </Button>
            </nav>
          )}
        </>
      )}
    </Panel>
  );
}

function ChangedRuleRow({ rule }: { rule: ChangedRule }) {
  const edits = countLabel(rule.held, "edit");
  // Edits from several suggestions are listed together in Reviews.
  const to = rule.proposalIds.length === 1 ? recordLink("proposal", rule.proposalIds[0]) : routes.reviews;
  return (
    <li>
      <Link className="kx-record-row kx-rule-row" to={to} aria-label={"Review " + edits + " based on: " + rule.before}>
        <RequirementChange before={rule.before} after={rule.after}
          gone={rule.removed ? "Removed" : "Removed or rewritten"} />
        <span className="kx-rule-footer">
          <span>{rule.taskKey ? rule.taskKey + " · " + rule.label : rule.label}</span>
          <span>{edits} on hold</span>
        </span>
        <ChevronRight size={18} aria-hidden="true" />
      </Link>
    </li>
  );
}

function StartHere() {
  return (
    <Panel title="Start here">
      <ol className="kx-start-steps">
        <li>
          <span>Connect Codex or Claude Code to Kinlet. You only do this once.</span>
          <ActionLink primary to={routes.agents + "&connect=1"}>Connect an agent</ActionLink>
        </li>
        <li>
          <span>Ask it to suggest edits to your Jira tasks.</span>
          <ActionLink to={routes.agents + "&task=new"}>Ask an agent</ActionLink>
        </li>
        <li>
          <span>Come back here to review its edits. Nothing reaches Jira until you approve it.</span>
        </li>
      </ol>
      <p className="kx-start-example">
        Want to see how it works first?{" "}
        <Link className="text-link" to="/jira?example=guided">Try the 2-minute example</Link> or{" "}
        <Link className="text-link" to="/jira?view=practice">practice with real Jira tasks</Link>.
      </p>
    </Panel>
  );
}

function NeedsYourDecision({
  attention: { data, failure, decisions, refresh },
}: {
  attention: ReviewAttentionState;
}) {
  return (
    <Panel title="Review queue">
      {failure ? (
        <Feedback kind="error">
          <span>{failure.message}</span> <Button size="small" onClick={refresh}>Try again</Button>{" "}
          {failure.reference && <CopyReference reference={failure.reference} />}
        </Feedback>
      ) : !data ? (
        <Feedback kind="loading">Checking reviews…</Feedback>
      ) : decisions.length ? (
        <DecisionList rows={decisions} label="Decisions" />
      ) : (
        <p className="kx-meta">Nothing to review.</p>
      )}
    </Panel>
  );
}

/** Finds published edits whose approval reason contains the search text. */
function useApprovalReasons(query: string) {
  const [result, setResult] = useState<{ query: string; matches: Map<string, string>; error?: UiError | string }>();
  useEffect(() => {
    if (query.length < 2) return;
    let active = true;
    // Wait for a pause in typing so each word is one search.
    const timer = window.setTimeout(() => {
      workspaceRequest<{ hits: Array<{ publicationId: string; reason: string }> }>("searchApprovals", { query }).then(
        ({ hits }) => {
          if (active) setResult({ query, matches: new Map(hits.map((hit) => [hit.publicationId, hit.reason])) });
        },
        (reason) => {
          if (active) setResult({ query, matches: new Map(), error: projectError(reason, "search approval reasons") });
        },
      );
    }, 500);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [query]);
  const current = result?.query === query ? result : undefined;
  return {
    matches: current?.matches ?? new Map<string, string>(),
    error: current?.error,
    busy: query.length >= 2 && !current,
  };
}

function ReviewList({
  workspace,
  attention,
}: {
  workspace: WorkspaceSummary;
  attention: ReviewAttentionState;
}) {
  const [active, setActive] = useState<"review" | "published">("review");
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("All");
  const [limit, setLimit] = useState(10);
  const tabId = useId();
  const searchText = search.trim();
  const reasons = useApprovalReasons(active === "published" ? searchText : "");
  const proposals = new Map(workspace.proposals.map((proposal) => [proposal.id, proposal]));
  const published: DecisionRow[] = workspace.publications.filter(({ steps }) =>
    steps?.length && steps.every((step) => step === "applied" || step === "already_present"),
  ).map((receipt) => {
    const proposal = proposals.get(receipt.proposalId ?? "");
    return {
      id: receipt.id,
      fromAgent: proposal?.branchId ? Boolean(proposal.runId) : undefined,
      name: proposal?.name ?? "Approved edits",
      at: receipt.approvedAt,
      to: recordLink("publication", receipt.id),
      action: "Review",
      statuses: [{ text: "Published", tone: "success" }],
    };
  });
  const allRows = active === "review" ? attention.decisions : published;
  const rows = [...allRows].sort((a, b) => b.at.localeCompare(a.at)).filter((row) => {
    if (!row.name.toLocaleLowerCase().includes(searchText.toLocaleLowerCase()) && !reasons.matches.has(row.id)) return false;
    if (filter === "All") return true;
    if (active === "published") return Date.now() - Date.parse(row.at) <= (filter === "Last 7 days" ? 7 : 30) * 86400000;
    return row.statuses.some(({ text }) => text === filter || (filter === "Ready for review" && text.endsWith("ready for review")));
  }).map((row) => ({ ...row, reason: reasons.matches.get(row.id) }));

  return (
    <div className="kx-panel">
      <div className="kx-segment" role="tablist" aria-label="Review status">
        {(["review", "published"] as const).map((tab) => (
          <Button key={tab} id={tabId + "-" + tab} role="tab"
            variant={active === tab ? "secondary" : "ghost"}
            aria-selected={active === tab} aria-controls={tabId + "-results"}
            tabIndex={active === tab ? 0 : -1} onClick={() => { setActive(tab); setFilter("All"); setLimit(10); }}
            onKeyDown={(event) => {
              if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
              event.preventDefault();
              const next = event.key === "Home" ? "review" : event.key === "End" ? "published"
                : tab === "review" ? "published" : "review";
              setActive(next);
              setFilter("All");
              setLimit(10);
              document.getElementById(tabId + "-" + next)?.focus();
            }}
          >
            {tab === "review" ? "To review" + (attention.data && !attention.failure ? " (" + attention.decisions.length + ")" : "") : "Published"}
          </Button>
        ))}
      </div>
      {allRows.length > (active === "published" ? 0 : 5) && <div className="kx-filters">
        <label>{active === "published" ? "Search by name or approval reason" : "Search reviews"}
          <input type="search" maxLength={200} value={search} onChange={(e) => { setSearch(e.target.value); setLimit(10); }} /></label>
        <label>{active === "published" ? "When" : "Status"}<select value={filter} onChange={(e) => { setFilter(e.target.value); setLimit(10); }}>
          {(active === "review" ? ["All", "Ready for review", "On hold", "Approved, not published yet", "Changed in Jira"] : ["All", "Last 7 days", "Last 30 days"]).map((item) => <option key={item} value={item}>{active === "published" && item === "All" ? "Any time" : item}</option>)}
        </select></label>
      </div>}
      <div id={tabId + "-results"} role="tabpanel" aria-labelledby={tabId + "-" + active} tabIndex={0}>
        {reasons.error && <Feedback kind="error"><ErrorNotice error={reasons.error} /></Feedback>}
        {active === "review" && attention.failure ? (
          <Feedback kind="error">
            <span>{attention.failure.message}</span> <Button size="small" onClick={attention.refresh}>Try again</Button>{" "}
            {attention.failure.reference && <CopyReference reference={attention.failure.reference} />}
          </Feedback>
        ) : active === "review" && !attention.data ? (
          <Feedback kind="loading">Checking proposals…</Feedback>
        ) : rows.length ? (
          <><DecisionList rows={rows.slice(0, limit)} />
          {rows.length > limit && <Button variant="ghost" onClick={() => setLimit((n) => n + 10)}>Show more</Button>}</>
        ) : reasons.busy ? (
          <Feedback kind="loading">Searching approval reasons…</Feedback>
        ) : allRows.length ? (
          <p className="kx-meta">No matching reviews.</p>
        ) : active === "published" ? (
          <p className="kx-meta">No published edits yet.</p>
        ) : workspace.proposals.length ? (
          <p className="kx-meta">No proposals waiting in recent reviews.</p>
        ) : (
          <Empty title="No proposals yet." action={<ActionLink primary to={routes.agents + "&task=new"}>Ask an agent</ActionLink>}>
            Ask an agent to suggest edits to your Jira tasks.
          </Empty>
        )}
      </div>
    </div>
  );
}

function HelpView() {
  return (
    <>
      <PageTitle title="Help" />
      <Panel title="Guided example">
        <p>Review two proposed edits after a checkout requirement changes.</p>
        <ActionLink primary to="/jira?example=guided">Try the 2-minute example</ActionLink>
      </Panel>
      <Panel title="Practice in Jira">
        <p>Kinlet adds two practice tasks to this project, after you confirm, and walks you through one review.</p>
        <ActionLink to="/jira?view=practice">Practice with real Jira tasks</ActionLink>
      </Panel>
      <Panel title="Agent setup">
        <p>Connect Codex or Claude Code to this project.</p>
        <ActionLink to={routes.agents}>Connect an agent</ActionLink>
      </Panel>
      <footer>
        <NativeRecordLink className="text-link" href="https://github.com/kinlet-codegeist/kinlet#readme">
          Read the full guide
        </NativeRecordLink>
      </footer>
    </>
  );
}

function SettingsMore({ canManage }: { canManage: boolean }) {
  return (
    <Panel title="More" className="kx-settings-more">
      <CrossProjectImpact inline />
      <WorkspaceRetention canManage={canManage} />
    </Panel>
  );
}

function ClassicTicketTools({ canManage }: { canManage: boolean }) {
  const [templates, setTemplates] = useState<ReviewTemplate[]>();
  const [error, setError] = useState<UiError>();
  useEffect(() => {
    let active = true;
    workspaceRequest<ReviewTemplate[]>("templates").then(
      (items) => { if (active) setTemplates(items); },
      (reason) => { if (active) setError(projectError(reason, "load the review rules")); },
    );
    return () => { active = false; };
  }, []);
  const links = [
    ["branches", "Branch inbox"],
    ["plans", "Plans to review"],
    ["decisions", "Find a decision"],
    ["compare-decision", "Compare decision options"],
    ["attention", "Review priorities"],
  ] as const;
  return (
    <>
      <Link className="text-link kx-back" to={routes.settings}>
        <ArrowLeft size={16} aria-hidden="true" /> Back to Settings
      </Link>
      <PageTitle title="Classic ticket tools" description="Earlier ticket-by-ticket tools." />
      <Panel title="Ticket tools">
        <ul className="kx-list">
          <li><Link className="text-link" to="/jira?example=checkout">Checkout example</Link></li>
          {links.map(([view, label]) => (
            <li key={view}>
              <Link className="kx-row-title" to={"/jira?view=" + view}>{label}</Link>
            </li>
          ))}
        </ul>
      </Panel>
      <JiraTaskPicker title="Jira checkpoints" />
      <Panel title="Review rules">
        {templates ? (
          <TemplateSettings templates={templates} canManage={canManage} embedded
            onSaved={(saved) => setTemplates((items) => items?.map((item) => item.id === saved.id ? saved : item))}
          />
        ) : error ? <Feedback kind="error"><ErrorNotice error={error} /></Feedback>
          : <Feedback kind="loading">Loading review rules…</Feedback>}
      </Panel>
    </>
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

function suggestedAgentTask(version: AgentTaskVersion) {
  const source = version.sourceCount === 1 ? version.readableSources[0] : undefined;
  if (source?.source.kind === "jira")
    return `Review ${source.key} against its linked requirements and propose any needed edits.`;
  if (source?.source.kind === "confluence")
    return `Review the tasks that link to ${source.title} and propose edits that follow its current wording.`;
  return "Review these tasks against their linked requirements and propose any needed edits.";
}

function NewAgentTask({
  workspace,
  onPrepared,
  onClose,
}: {
  workspace: WorkspaceSummary;
  onPrepared: () => void;
  onClose: () => void;
}) {
  const [params] = useSearchParams();
  const selectedId = params.get("version");
  const [selection, setSelection] = useState<{
    id: string; version?: AgentTaskVersion; error?: UiError;
  }>();
  const selectedVersion = selection?.id === selectedId ? selection?.version : undefined;
  const version = selectedId ? selectedVersion : workspace.latestAutomaticVersion;
  const versionDate = version?.recordedAt ?? version?.finishedAt;
  const tracking = useTracking();
  const [objective, setObjective] = useState("");
  const objectiveInput = useRef<HTMLTextAreaElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<UiError>();
  const [clipboardTask, setClipboardTask] = useState<string>();
  const [copied, setCopied] = useState(false);
  const pending = useRef<{
    input: string; branchRequest: string; taskRequest: string;
    versionId?: string; branchId?: string; taskId?: string;
  }>(null);

  useEffect(() => {
    if (!selectedId) return;
    let active = true;
    workspaceRequest<AgentTaskVersion>("checkpointSummary", { checkpointId: selectedId, includeAgentSources: true }).then(
      (value) => {
        if (!active) return;
        setObjective(suggestedAgentTask(value));
        setSelection({ id: selectedId, version: value });
      },
      (reason) => { if (active) setSelection({ id: selectedId, error: projectError(reason, "open this version") }); },
    );
    return () => { active = false; };
  }, [selectedId]);

  useEffect(() => {
    if (!selectedVersion) return;
    objectiveInput.current?.focus();
    objectiveInput.current?.select();
  }, [selectedVersion]);

  const lastSync = tracking.status?.lastSuccessfulSync;
  const found = tracking.status?.lastSyncCounts;
  const foundSources = !found || found.issues + found.pages + found.additional > 0;
  useEffect(() => {
    if (!selectedId && !version && lastSync) onPrepared();
  }, [lastSync, selectedId]);

  async function prepare(event: FormEvent) {
    event.preventDefault();
    const task = objective.trim();
    if (!version || !versionDate || !task || busy) return;
    setBusy(true);
    setError(undefined);
    setClipboardTask(undefined);
    setCopied(false);
    const input = JSON.stringify([selectedId, task]);
    if (pending.current?.input !== input) {
      pending.current = {
        input, branchRequest: crypto.randomUUID(), taskRequest: crypto.randomUUID(),
      };
    }
    const request = pending.current;
    try {
      if (!request.versionId) {
        request.versionId = version.automatic
          ? (await workspaceRequest<CheckpointSummary>("openProjectState", { captureId: version.id })).id
          : version.id;
      }
      if (!request.branchId) {
        const created = await workspaceRequest<{ id: string }>("createBranch", {
          checkpointId: request.versionId,
          name: [...task].slice(0, 60).join("").slice(0, 100).replace(/[\uD800-\uDBFF]$/, "").trimEnd(),
          requestId: request.branchRequest,
        });
        request.branchId = created.id;
      }
      if (!request.taskId) {
        const created = await workspaceRequest<{ id: string }>("openRun", {
          branchId: request.branchId,
          expectedRevision: 0,
          requestId: request.taskRequest,
          objective: task,
        });
        request.taskId = created.id;
        onPrepared();
      }
      try {
        await navigator.clipboard.writeText(codexInstructions(request.taskId, task));
        setCopied(true);
        setObjective("");
        pending.current = null;
      } catch {
        setClipboardTask(request.taskId);
      }
    } catch (reason) {
      setError(projectError(reason, "prepare this request"));
    } finally {
      setBusy(false);
    }
  }

  const selectionError = selection && selection.id === selectedId ? selection.error : undefined;
  return (
    <div>
      {copied ? (
        <><p>Copied. Paste it into Codex or Claude Code. The proposal will appear in Reviews.</p><Button onClick={onClose}>Done</Button></>
      ) : versionDate ? (
        <form className="workspace-form" onSubmit={prepare}>
          {selectedVersion && (
            <div>
              <p className="kx-meta">As saved on {projectShortDate(versionDate)}</p>
              {selectedVersion.readableSources.length ? (
                <ul>
                  {selectedVersion.readableSources.slice(0, 5).map(({ source, key, title }) => (
                    <li key={source.kind + ":" + source.id}>
                      {source.kind === "jira" ? key + " · " : ""}{title}
                    </li>
                  ))}
                </ul>
              ) : <p>No saved tasks or pages you can open.</p>}
              {selectedVersion.readableSources.length > 5 && (
                <p className="kx-meta">+{selectedVersion.readableSources.length - 5} more</p>
              )}
            </div>
          )}
          <label>
            What should the agent do?
            <textarea ref={objectiveInput} required disabled={busy} maxLength={1000} rows={3}
              placeholder="Draft acceptance checks for payment retry."
              value={objective} onChange={(event) => setObjective(event.target.value)} />
          </label>
          {!selectedId && (lastSync && Number.isFinite(Date.parse(lastSync)) ? (
            Date.now() - Date.parse(lastSync) > 2 * 60 * 60 * 1000 ? (
              <div className="kx-actions">
                <p className="kx-meta">Tracking hasn't checked since {projectDate(lastSync)}.</p>
                <Button disabled={tracking.busy || !workspace.canManage} onClick={() => void tracking.act("retryTracking").then(onPrepared)}>Check for changes</Button>
                {!workspace.canManage && <span className="kx-meta">A project or Jira admin can check for changes.</span>}
              </div>
            ) : <p className="kx-meta"><span>Uses your tasks and pages as of the last check, <RelativeProjectTime at={lastSync} />.</span></p>
          ) : <p className="kx-meta">The last successful check is unavailable.</p>)}
          {tracking.error && <Feedback kind="error"><ErrorNotice error={tracking.error} /></Feedback>}
          <Button type="submit" variant="primary" disabled={busy || !objective.trim()}
            disabledReason={busy ? undefined : "Describe what the agent should do."}>
            {busy ? "Preparing…" : "Copy agent instructions"}
          </Button>
          {error && <Feedback kind="error"><ErrorNotice error={error} /></Feedback>}
          {clipboardTask && (
            <Feedback kind="error">
              Couldn’t copy the instructions.{" "}
              <Link className="text-link" to={recordLink("session", clipboardTask)}>Open the request</Link>{" "}
              to copy them.
            </Feedback>
          )}
          {copied && <Feedback kind="success">Instructions copied. Paste them into your agent.</Feedback>}
        </form>
      ) : selectionError || tracking.error ? (
        <Feedback kind="error"><ErrorNotice error={selectionError ?? tracking.error ?? ""} /></Feedback>
      ) : selectedId ? (
        version ? <Feedback>This version is still being saved.</Feedback> : <Feedback kind="loading">Opening the selected version…</Feedback>
      ) : !tracking.status || tracking.initial ? (
        <Feedback kind="loading">{tracking.initial ? "Saving the first versions…" : "Checking tracking status…"}</Feedback>
      ) : tracking.status.enabled ? (
        <>
          {tracking.status.syncFailure && (
            <Feedback kind="error">
              <ErrorNotice error={failureNotice(tracking.status.syncFailure, "sync this project")} />
            </Feedback>
          )}
          <Empty
            title={foundSources || tracking.status.syncFailure
              ? "No saved tasks or pages yet"
              : "Your Jira project is empty"}
            action={<div className="kx-actions">
              {workspace.canManage ? (
                <Button variant="primary" disabled={tracking.busy}
                  onClick={() => void tracking.act("retryTracking").then(onPrepared)}>
                  {tracking.busy ? "Checking…" : "Check Jira again"}
                </Button>
              ) : (
                <Button disabled={tracking.busy} onClick={() => void tracking.act().then(onPrepared)}>Check again</Button>
              )}
              {!foundSources && !tracking.status.syncFailure && (
                <ActionLink to="/jira?view=practice">Practice with real Jira tasks</ActionLink>
              )}
            </div>}
          >
            {foundSources || tracking.status.syncFailure
              ? "An agent needs at least one saved task or page to work from."
              : "Agents suggest edits to tasks you already have in Jira. Add one there and check again, or start with the practice, which adds two for you."}
          </Empty>
          {lastSync && <p className="kx-meta"><span>Last checked <RelativeProjectTime at={lastSync} />.</span></p>}
        </>
      ) : workspace.canManage ? (
        <Empty title="Turn on tracking so Kinlet can save your tasks and pages first" action={
          <Button variant="primary" disabled={tracking.busy} onClick={() => void tracking.act("enableTracking").then(onPrepared)}>
            Turn on tracking
          </Button>
        } />
      ) : (
        <p>Ask a project or Jira admin to turn on tracking first.</p>
      )}
    </div>
  );
}

const overviewSteps = [
  { Icon: Bot, label: "Agent proposes edits" },
  { Icon: FileText, label: "Each edit quotes a requirement" },
  { Icon: Flag, label: "Changed requirement → edit held" },
  { Icon: SquareCheck, label: "You approve the rest" },
];

function OverviewTracking({
  tracking: { status, initial, error, busy, act },
  canManage,
}: {
  tracking: ReturnType<typeof useTracking>;
  canManage: boolean;
}) {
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
  return <TrackingSummary status={status} initial={initial} settingsLink />;
}

function TrackingSummary({ status, initial, settingsLink = false }: {
  status?: TrackingStatus;
  initial?: boolean;
  settingsLink?: boolean;
}) {
  const counts = status?.lastSyncCounts;
  const pageCount = counts ? counts.pages + counts.additional : 0;
  const syncing = "Saving the first versions" +
    (status?.phase ? " · " + phaseLabels[status.phase] : "") + "…";
  return (
    <p className="kx-overview-meta kx-overview-tracking" aria-live="polite">
      <span>{!status ? "Checking tracking status…" : initial ? syncing : !status.enabled
        ? "Tracking off" : status.syncFailure ? "Tracking needs attention" : counts && counts.issues + pageCount
        ? "Tracking " + countLabel(counts.issues, "Jira task") +
          (pageCount ? " and " + countLabel(pageCount, "Confluence page") : "")
        : "Tracking on"}</span>
      {status?.enabled && status.lastSuccessfulSync && (
        <span>last checked <RelativeProjectTime at={status.lastSuccessfulSync} /></span>
      )}
      {settingsLink && <Link className="text-link" to={routes.settings} aria-label="Tracking settings">Settings</Link>}
    </p>
  );
}

function RecentlySaved({ scan }: { scan?: string }) {
  const { hidden, toggle } = useHideable("recently-saved", "recent activity");
  // While hidden, the list isn't loaded at all.
  return hidden
    ? <Panel title="Recent activity" action={toggle}>{null}</Panel>
    : <HistoryView compact scan={scan} toggle={toggle} />;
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
    !data.proposals.length && !attention.decisions.length && !hasReviews;
  const edits = attention.data?.edits;
  const rules = attention.data?.changedRules ?? [];
  const summary = !attention.failure && edits && editTotal(edits) > 0 && (
    <>
      <EditsSoFar edits={edits} explainHold={!rules.length} />
      {rules.length > 0 && <ChangedRules rules={rules} />}
    </>
  );
  const canManage = data?.canManage ?? false;
  const example = !error && data && !hasReviews && exampleWorkKept && (
    <Panel title="Suggested edits" action={<Status>Example only</Status>}>
      <p>
        {countLabel(exampleWorkKept.kept, "edit kept", "edits kept")} · {countLabel(exampleWorkKept.fixed, "edit fixed", "edits fixed")}
      </p>
    </Panel>
  );

  const gettingStarted = !error && data && !tracking.error && status?.enabled &&
    !attention.failure && attention.data &&
    !data.proposals.length && !attention.decisions.length && !hasReviews;
  const loading = !hasReviews && !data?.proposals.length && !attention.decisions.length &&
    !status?.enabled && !error && !tracking.error && !attention.failure &&
    (!data || !status || !attention.data);
  if (loading)
    return <Feedback kind="loading">Loading project overview…</Feedback>;

  if (newProject) {
    return (
      <>
        <section className="kx-panel kx-onboarding">
          <div className="kx-onboarding-intro">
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
              ) : <span className="kx-meta">Ask a project or Jira admin to turn on tracking.</span>}
            </div>
            {tracking.error && <Feedback kind="error"><ErrorNotice error={tracking.error} /></Feedback>}
          </div>
          <figure className="kx-onboarding-example">
            <figcaption>Example: one rule changed</figcaption>
            <p>
              <del>{guidedCheckout.earlierRule}</del>{" "}
              <ins>{guidedCheckout.currentRule}</ins>
            </p>
            <ul className="kx-example-edits">
              <ExampleEdit field="Title" status="On hold" tone="warning" note="It quotes the old rule.">
                {guidedCheckout.heldTitle}
              </ExampleEdit>
              <ExampleEdit field="Description" status="Ready for review" tone="success" note="Its rule didn't change.">
                {guidedCheckout.keptDescription}
              </ExampleEdit>
            </ul>
          </figure>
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
      {gettingStarted ? <StartHere /> : <NeedsYourDecision attention={attention} />}
      <div className="kx-columns kx-overview-columns">
        {error ? (
          <Panel title="Suggested edits">
            <Feedback kind="error">
              <ErrorNotice error={error} /> <Button size="small" onClick={retry}>Try again</Button>
            </Feedback>
          </Panel>
        ) : summary ? (
          <div>{summary}</div>
        ) : example}
        {status || tracking.error ? (
          <RecentlySaved scan={status?.lastSuccessfulSync} />
        ) : (
          <Panel title="Recent activity">
            <Feedback kind="loading">Loading saved versions…</Feedback>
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
  const summary = useWorkspace(section === "agents");
  const [params, setParams] = useSearchParams();
  const [dialog, setDialog] = useState<"task" | "connect" | null>(
    params.get("task") === "new" ? "task" : params.get("connect") === "1" ? "connect" : null,
  );
  useEffect(() => {
    if (params.get("task") === "new") setDialog("task");
    else if (params.get("connect") === "1") setDialog("connect");
  }, [params]);
  const [taskSearch, setTaskSearch] = useState("");
  const [taskFilter, setTaskFilter] = useState("All");
  const [taskLimit, setTaskLimit] = useState(5);
  const closeDialog = () => {
    setDialog(null);
    if (params.has("task") || params.has("connect") || params.has("version")) {
      const next = new URLSearchParams(params);
      next.delete("task"); next.delete("connect"); next.delete("version");
      setParams(next, { replace: true });
    }
  };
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
      <HistoryView workspace={workspace} />
    );

  if (section === "agents") {
    const tasks = workspace.runs.map((run) => {
      const proposal = workspace.proposals.find(({ runId }) => runId === run.id);
      return { run, status: proposal?.done ? "Done" : proposal ? "Proposal ready" : "Waiting for agent" };
    }).sort((a, b) => b.run.createdAt.localeCompare(a.run.createdAt));
    const filtered = tasks.filter(({ run, status }) =>
      (run.objective ?? "Request unavailable").toLocaleLowerCase().includes(taskSearch.toLocaleLowerCase()) &&
      (taskFilter === "All" || status === taskFilter),
    );
    return (
      <>
        <PageTitle title="Agents"
          description={<>Ask an agent to suggest edits to your Jira tasks. They wait for you in <Link to={routes.reviews}>Reviews</Link>.</>}
          actions={<><Button variant="primary" onClick={() => setDialog("task")}>Ask an agent</Button>
            <Button onClick={() => setDialog("connect")}>Connect an agent</Button></>}
        />
        {!tasks.length && <ConnectionPanel address={workspace.mcpAddress} inline />}
        {(!!tasks.length || !!workspace.agents?.length) && <Panel title="Your agents">
          {workspace.agents?.length ? <ul className="kx-agent-list">
            {workspace.agents.map(({ name, lastUsedAt }) => (
              <li key={name ?? ""}>
                <span className="kx-timeline-icon"><Bot size={16} aria-hidden="true" /></span>
                <strong>{name ?? "Unnamed agent"}</strong>
                <span className="kx-meta"><span>Last used Kinlet <RelativeProjectTime at={lastUsedAt} /></span></span>
              </li>
            ))}
          </ul> : <p className="kx-meta">Codex, Claude Code or another agent appears here the next time it picks up a request.</p>}
        </Panel>}
        <Panel title="Requests">
          {tasks.length > 5 && <div className="kx-filters">
            <label>Search requests<input value={taskSearch} onChange={(e) => { setTaskSearch(e.target.value); setTaskLimit(5); }} /></label>
            <label>Status<select value={taskFilter} onChange={(e) => { setTaskFilter(e.target.value); setTaskLimit(5); }}>
              {["All", "Waiting for agent", "Proposal ready", "Done"].map((item) => <option key={item}>{item}</option>)}
            </select></label>
          </div>}
          {filtered.length ? <ul className="kx-list">
            {filtered.slice(0, taskLimit).map(({ run, status }) => (
              <ProjectRow key={run.id} to={recordLink("session", run.id)} action="Open request" iconOnly>
                <div className="kx-row-body">
                  <strong className="kx-row-title kx-task-title">{run.objective ?? "Request unavailable"}</strong>
                  <p className="kx-overview-meta"><RelativeProjectTime at={run.createdAt} />
                    <Status tone={status === "Done" ? "success" : status === "Proposal ready" ? "info" : "neutral"}>{status}</Status>
                  </p>
                </div>
              </ProjectRow>
            ))}
          </ul> : <p className="kx-meta">{tasks.length ? "No matching requests." : "No requests yet."}</p>}
          {filtered.length > taskLimit && <Button variant="ghost" onClick={() => setTaskLimit((n) => n + 5)}>Show more</Button>}
        </Panel>
        {dialog === "task" && <Dialog title={params.has("version") ? "Give this version to an agent" : "Ask an agent"} onClose={closeDialog}>
          <NewAgentTask key={params.get("version") ?? "new"} workspace={workspace} onPrepared={retry} onClose={closeDialog} />
        </Dialog>}
        {dialog === "connect" && <Dialog title="Connect an agent" onClose={closeDialog}>
          <ConnectionPanel address={workspace.mcpAddress} showRovo />
        </Dialog>}
      </>
    );
  }

  if (section === "project-reviews")
    return (
      <>
        <PageTitle
          title="Reviews"
          description="Approve agent edits before they change Jira."
        />
        <ReviewList workspace={workspace} attention={attention} />
      </>
    );
  if (section === "classic") return <ClassicTicketTools canManage={workspace.canManage} />;

  return (
    <>
      <PageTitle title="Settings" />
      {!workspace.canManage && <Feedback>A project or Jira admin can change these settings.</Feedback>}
      <Tracking canManage={workspace.canManage} />
      <SettingsMore canManage={workspace.canManage} />
    </>
  );
}

function ConnectionPanel({ address, showRovo = false, inline = false }: { address?: string; showRovo?: boolean; inline?: boolean }) {
  const [params] = useSearchParams();
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (params.get("connect") === "1") panel.current?.focus();
  }, [params]);
  const [clipboard, setClipboard] = useState<"copied" | "failed">();
  const [recentTaskKey, setRecentTaskKey] = useState<string>();
  useEffect(() => {
    let active = true;
    recentTickets(1).then((tickets) => {
      if (active) setRecentTaskKey(tickets?.find(({ key }) =>
        typeof key === "string" && key.startsWith(runtime.projectKey + "-"),
      )?.key);
    }, () => {});
    return () => { active = false; };
  }, []);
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
    <div ref={panel} tabIndex={-1}>
    <Panel title={inline ? "Connect an agent" : undefined} className="kx-connect-agent">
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
      {showRovo && <div className="kx-meta">
        <ProviderIcon provider="Rovo" size={22} />
        <span>Ask Rovo: “What changed since we reviewed {recentTaskKey ?? "this task"}?” or “Why did we approve the last change to {recentTaskKey ?? "this task"}?”</span>
      </div>}
    </Panel>
    </div>
  );
}
