import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import {
  sourceKey,
  type BranchRevision,
  type Coverage,
  type DraftChange,
} from "../domain/workspace";
import { workspaceRequest } from "../platform/workspace";
import { ErrorNotice, projectError, type UiError } from "./ErrorNotice";
import { Feedback, projectDate, recordLink } from "./ProjectUI";
import { Button } from "./ui";

export type SavedDraftDate = Pick<BranchRevision, "revision" | "createdAt">;

export function WorkspaceDraftHistory({
  branchId,
  revisions,
  sources,
  title = "Draft history",
  onFork,
}: {
  branchId: string;
  revisions: SavedDraftDate[];
  sources?: Coverage["sources"];
  title?: string;
  onFork?: (id: string) => Promise<void>;
}) {
  const navigate = useNavigate();
  const [opened, setOpened] = useState<
    SavedDraftDate & { changes: DraftChange[] }
  >();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<UiError>();
  if (!revisions.length) return null;

  async function read(revision: SavedDraftDate) {
    setOpened(undefined);
    setBusy(true);
    setError(undefined);
    try {
      const result = await workspaceRequest<{ changes: DraftChange[] }>(
        "revision",
        {
          branchId,
          revision: revision.revision,
        },
      );
      setOpened({ ...revision, changes: result.changes });
    } catch (reason) {
      setError(projectError(reason, "open this saved draft"));
    } finally {
      setBusy(false);
    }
  }

  async function fork(event: FormEvent) {
    event.preventDefault();
    if (!opened || !name.trim() || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      const branch = await workspaceRequest<{ id: string }>("forkRevision", {
        branchId,
        revision: opened.revision,
        name,
        requestId: crypto.randomUUID(),
      });
      if (onFork) await onFork(branch.id);
      else navigate(recordLink("branch", branch.id));
    } catch (reason) {
      setError(projectError(reason, "create a branch from this draft"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <details className="kx-disclosure">
      <summary>{title}</summary>
      {error && (
        <Feedback kind="error">
          <ErrorNotice error={error} />
        </Feedback>
      )}
      <ol>
        {revisions.map((revision) => (
          <li key={revision.revision}>
            <Button
              variant="ghost"
              size="small"
              disabled={busy}
              onClick={() => void read(revision)}
            >
              View draft saved {projectDate(revision.createdAt)}
            </Button>
          </li>
        ))}
      </ol>
      {opened && (
        <article>
          <h3>Draft saved {projectDate(opened.createdAt)}</h3>
          <form
            className="workspace-form"
            onSubmit={(event) => void fork(event)}
          >
            <label>
              New branch name
              <input
                value={name}
                required
                maxLength={100}
                disabled={busy}
                onChange={(event) => setName(event.target.value)}
              />
            </label>
            <Button type="submit" disabled={busy || !name.trim()}>
              Create branch from this draft
            </Button>
          </form>
          {opened.changes.length ? (
            opened.changes.map((change) => (
              <div className="workspace-choice" key={sourceKey(change.source)}>
                <strong>
                  {sources?.find(
                    ({ source }) =>
                      sourceKey(source) === sourceKey(change.source),
                  )?.label ??
                    (change.source.kind === "jira"
                      ? "Jira task"
                      : "Confluence page")}
                </strong>
                {change.title && <p>{change.title}</p>}
                {change.body !== undefined && (
                  <p className="plan-wording">
                    {change.body || "Clear wording"}
                  </p>
                )}
                {change.priorityId && (
                  <p>
                    {sources
                      ? "Priority ID " + change.priorityId
                      : "Priority changed"}
                  </p>
                )}
              </div>
            ))
          ) : (
            <p>No visible draft changes.</p>
          )}
        </article>
      )}
    </details>
  );
}
