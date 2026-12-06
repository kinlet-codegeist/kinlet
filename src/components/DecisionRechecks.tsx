import { ErrorNotice, projectError, type UiError } from "./ErrorNotice";
import { useRef, useState } from "react";
import { Link } from "react-router-dom";
import {
  sourceKey,
  type DecisionRecheck,
  type DecisionRecheckPage,
  type SourceRef,
} from "../domain/workspace";
import { workspaceRequest } from "../platform/workspace";
import { Feedback, fieldLabel, projectDate, recordLink } from "./ProjectUI";
import { Button } from "./ui";
import { SupportingRequirement } from "./WorkspaceWork";

export function DecisionRechecks({
  checkpointId,
  source,
  onBranch,
}: {
  checkpointId: string;
  source: SourceRef;
  onBranch: (id: string) => Promise<void>;
}) {
  const [result, setResult] = useState<DecisionRecheckPage>();
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState<UiError | string>("");
  const requests = useRef(new Map<string, string>());
  async function perform(label: string, work: () => Promise<void>) {
    setBusy(label);
    setError("");
    try {
      await work();
    } catch (err) {
      setError(projectError(err));
    } finally {
      setBusy(undefined);
    }
  }

  async function load(cursor?: NonNullable<DecisionRecheckPage["next"]>) {
    const page = await workspaceRequest<DecisionRecheckPage>(
      "recheckDecisions",
      {
        checkpointId,
        source,
        cursor,
        sourceVersion: cursor ? result?.sourceVersion : undefined,
      },
    );
    setResult({
      ...page,
      hits:
        cursor && result && !page.sourceUnavailable
          ? [...result.hits, ...page.hits]
          : page.hits,
    });
  }

  async function followUp(hit: DecisionRecheck, key: string) {
    const requestId = requests.current.get(key) ?? crypto.randomUUID();
    requests.current.set(key, requestId);
    const branch = await workspaceRequest<{ id: string }>("followUpRecheck", {
      checkpointId,
      source,
      publicationId: hit.publicationId,
      step: hit.step,
      requestId,
    });
    await onBranch(branch.id);
  }

  return (
    <section className="kx-evidence-group" aria-label="Past approvals">
      <Button
        disabled={!!busy}
        onClick={() => void perform("check", () => load())}
      >
        {busy === "check"
          ? "Checking past approvals…"
          : "What should we recheck?"}
      </Button>
      {error && <Feedback kind="error"><ErrorNotice error={error} /></Feedback>}
      {result?.sourceUnavailable && (
        <Feedback>
          The current Confluence page is unavailable or too large to open.
        </Feedback>
      )}
      {result && !result.sourceUnavailable && (
        <>
          <h3>Past approvals to recheck</h3>
          <p>
            Evidence saved with each edit is compared with the current
            Confluence page.
          </p>
          {!result.hits.length && (
            <p>
              {result.next
                ? "No matches on this page."
                : "No visible approvals to recheck."}
            </p>
          )}
          {result.hits.map((hit) => {
            const key = hit.publicationId + ":" + hit.step;
            return (
              <article key={key} className="workspace-choice">
                <h4>
                  {hit.taskKey} · {fieldLabel(hit.field, hit.task.kind)} ·{" "}
                  {hit.title}
                </h4>
                <p className="kx-meta">
                  Approved{hit.approver ? " by " + hit.approver : ""}{" "}
                  <time dateTime={hit.approvedAt}>
                    {projectDate(hit.approvedAt)}
                  </time>
                </p>
                {hit.evidence.map((cite, index) => (
                  <SupportingRequirement
                    key={sourceKey(source) + ":" + cite.version + ":" + index}
                    cite={cite}
                    checkpointId={hit.baseId}
                    compareVersions
                  />
                ))}
                <div className="kx-actions">
                  <Link to={recordLink("publication", hit.publicationId)}>
                    Open approval receipt
                  </Link>
                  <Button
                    size="small"
                    disabled={!!busy}
                    onClick={() => void perform(key, () => followUp(hit, key))}
                  >
                    {busy === key ? "Opening follow-up…" : "Start a follow-up"}
                  </Button>
                </div>
              </article>
            );
          })}
          {result.next && (
            <Button
              disabled={!!busy}
              onClick={() =>
                void perform("more", () => load(result.next ?? undefined))
              }
            >
              Load earlier approvals
            </Button>
          )}
        </>
      )}
    </section>
  );
}
