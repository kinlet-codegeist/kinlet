import { ErrorNotice, projectError, type UiError } from "../components/ErrorNotice";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { workspaceRequest } from "../platform/workspace";
import { runtime } from "../platform/runtime";
import type { TaskReviewContext } from "../domain/workspace";
import { Feedback } from "../components/ProjectUI";
import { Button } from "../components/ui";
import {
  AgentInstructions,
  codexInstructions,
} from "../components/WorkspaceWork";

export function IssueAgentReview({ issueId }: { issueId: string }) {
  const [context, setContext] = useState<TaskReviewContext>();
  const [selected, setSelected] = useState<string[]>([]);
  const [objective, setObjective] = useState("");
  const [run, setRun] = useState<{ id: string; objective: string }>();
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const [error, setError] = useState<UiError | string>("");
  const requestId = useRef(crypto.randomUUID());
  const preparing = useRef(false);

  useEffect(() => {
    let active = true;
    setContext(undefined);
    setError("");
    void workspaceRequest<TaskReviewContext>("taskReviewContext", {
      issueId,
    }).then(
      (result) => {
        if (!active) return;
        setContext(result);
        setSelected(result.pages.map(({ id }) => id));
        setObjective(
          (value) =>
            value ||
            "Review the requirements for " +
              result.task.key +
              " and propose any needed edits.",
        );
      },
      (reason) => {
        if (active) setError(projectError(reason, "find linked requirements"));
      },
    );
    return () => {
      active = false;
    };
  }, [issueId, reload]);

  async function prepare(event: FormEvent) {
    event.preventDefault();
    if (!context || preparing.current || !objective.trim()) return;
    preparing.current = true;
    setBusy(true);
    setError("");
    try {
      const { id } = await workspaceRequest<{ id: string }>(
        "prepareTaskReview",
        {
          issueId,
          version: context.task.version,
          pages: context.pages
            .filter(({ id }) => selected.includes(id))
            .map(({ id, version }) => ({ id, version })),
          objective,
          requestId: requestId.current,
        },
      );
      await navigator.clipboard?.writeText(codexInstructions(id, objective.trim())).catch(() => {});
      setRun({ id, objective: objective.trim() });
    } catch (reason) {
      setError(projectError(reason, "prepare agent instructions"));
    } finally {
      preparing.current = false;
      setBusy(false);
    }
  }

  async function openKinlet() {
    setError("");
    try {
      const { router } = await import("@forge/bridge");
      const page = await router.getUrl({
        target: "module",
        moduleKey: "checkpoint-workspace",
        projectKey: runtime.projectKey,
      });
      if (!page) throw new Error("Kinlet project page unavailable.");
      page.searchParams.set("kinletView", "reviews");
      await router.navigate(page.href);
    } catch {
      setError("Open Kinlet from this Jira project and choose Reviews.");
    }
  }

  return (
    <main className="kx-shell card padded-card workspace-card kx-issue-agent-review">
      <h2>{run ? "Agent review ready" : "Prepare agent review"}</h2>
      {error && (
        <Feedback kind="error">
          <ErrorNotice error={error} />
          {!run && (
            <Button
              size="small"
              onClick={() => setReload((value) => value + 1)}
            >
              Find requirements again
            </Button>
          )}
        </Feedback>
      )}
      {!error && !context && (
        <Feedback kind="loading">Finding linked requirements…</Feedback>
      )}
      {run ? (
        <AgentInstructions
          runId={run.id}
          objective={run.objective}
          onOpenKinlet={() => void openKinlet()}
        />
      ) : (
        context && (
          <form
            className="workspace-form"
            onSubmit={(event) => void prepare(event)}
          >
            <p>
              <strong>{context.task.key + " · " + context.task.title}</strong>
            </p>
            <label>
              What should the agent review?
              <textarea
                required
                maxLength={1000}
                rows={3}
                value={objective}
                disabled={busy}
                onChange={(event) => setObjective(event.target.value)}
              />
            </label>
            {context.pages.length ? (
              <fieldset className="kx-issue-requirements">
                <legend>Linked requirements to include</legend>
                {context.pages.map((page) => (
                  <label key={page.id} className="workspace-checkbox kx-check">
                    <input
                      type="checkbox"
                      disabled={busy}
                      checked={selected.includes(page.id)}
                      onChange={(event) => {
                        const checked = event.target.checked;
                        setSelected((values) =>
                          checked
                            ? [...values, page.id]
                            : values.filter((id) => id !== page.id),
                        );
                      }}
                    />
                    {page.title + " · Linked from this Jira task"}
                  </label>
                ))}
              </fieldset>
            ) : (
              <p>You can prepare the review with this Jira task alone.</p>
            )}
            {context.suggestionsIncomplete && (
              <Feedback>
                Some linked requirements could not be included.
              </Feedback>
            )}
            <Button
              type="submit"
              variant="primary"
              disabled={busy || !objective.trim()}
              disabledReason={busy ? undefined : "Describe the task."}
            >
              {busy ? "Preparing…" : "Copy agent instructions"}
            </Button>
          </form>
        )
      )}
    </main>
  );
}
