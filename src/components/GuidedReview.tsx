import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowRight } from "lucide-react";
import {
  createGuidedCheckout,
  guidedCheckout,
  type ExampleWorkKept,
} from "../data/guided-checkout";
import { WorkspaceContext } from "../platform/workspace-context";
import { ActionLink, Feedback } from "./ProjectUI";
import { RepairEditor } from "./RepairEditor";
import { Button } from "./ui";
import { WorkspaceProposalReview, WorkspaceReceipt } from "./WorkspaceWork";
import { ExampleEdit } from "./ExampleEdit";

type Stage = "draft" | "approval" | "retry" | "held" | "fix" | "done";
const steps: Record<Stage, number> = {
  draft: 1,
  approval: 2,
  retry: 2,
  held: 3,
  fix: 3,
  done: 4,
};

export function GuidedReview({
  onComplete,
}: {
  onComplete: (work: ExampleWorkKept) => void;
}) {
  const [sample] = useState(createGuidedCheckout);
  const [stage, setStage] = useState<Stage>("draft");
  const [interrupted, setInterrupted] = useState<string>();
  const [repairReload, reloadRepair] = useState(0);
  const coach = useRef<HTMLElement>(null);
  const showReview =
    stage === "draft" || stage === "approval" || stage === "held";
  const outcome = sample.workKept();

  useEffect(() => {
    coach.current?.focus({ preventScroll: true });
    window.scrollTo({ top: 0 });
  }, [stage]);

  return (
    <WorkspaceContext.Provider
      value={{ request: sample.request, example: true }}
    >
      <div className="kx-example-banner">
        <p>
          <strong>Example</strong><span aria-hidden="true"> · </span>Sample data in your browser. Nothing is
          saved to Jira.
        </p>
        <Link className="text-link" to="/jira?view=help">
          Exit example
        </Link>
      </div>
      <div className="kx-guided-layout" data-coach={stage}>
        <aside
          className="kx-guided-coach"
          ref={coach}
          tabIndex={-1}
          aria-label="Example guide"
        >
          <h2>Step {steps[stage]} of 4</h2>
          {(stage === "draft" ||
            stage === "approval" ||
            stage === "retry") && (
            <>
              {stage === "draft" ? (
                <>
                  <p>
                    Codex proposed two edits to NOVA-6. Each one quotes the
                    requirement it's based on.
                  </p>
                  <Button
                    variant="primary"
                    onClick={() => {
                      sample.changeRequirement();
                      setStage("approval");
                    }}
                  >
                    See the requirement change
                  </Button>
                </>
              ) : (
                <>
                  <p>
                    The sign-in rule changed. Kinlet held the title because it
                    quoted that rule. The retry check still holds.
                  </p>
                  <p className="kx-guided-next">
                    <ArrowRight size={16} aria-hidden="true" />
                    {stage === "approval"
                      ? "Check Approve description, then approve and publish it."
                      : "Retry publishing the approved edit in the example."}
                  </p>
                </>
              )}
            </>
          )}
          {(stage === "held" || stage === "fix") && (
            <>
              <p>
                {stage === "held"
                  ? "The description is done. Now fix the held title so it follows the new rule."
                  : "The new rule is already selected. Write a title that follows it, then select Send for review."}
              </p>
              {stage === "held" ? (
                <p className="kx-guided-next">
                  <ArrowRight size={16} aria-hidden="true" /> Select Fix title.
                </p>
              ) : (
                <p>For example, “{guidedCheckout.suggestedTitle}”.</p>
              )}
            </>
          )}
          {stage === "done" && (
            <p>
              Done. You kept 1 edit and fixed 1 instead of throwing both away.
              Nothing was written to Jira. In a real project, the new title would
              wait in Reviews for approval.
            </p>
          )}
        </aside>
        <div className="kx-guided-content">
          {showReview && (
            <WorkspaceProposalReview
              key={stage}
              id={guidedCheckout.proposalId}
              standalone
              readOnly={stage === "draft"}
              initialReason={guidedCheckout.approvalReason}
              onPublished={() => setStage("held")}
              onPublishInterrupted={async (id) => {
                setInterrupted(id);
                setStage("retry");
              }}
              onBranch={async () => setStage("fix")}
            />
          )}
          {stage === "retry" && interrupted && (
            <>
              <h1 className="kx-guided-title">Publication</h1>
              <WorkspaceReceipt
                id={interrupted}
                onReview={() => setStage("approval")}
                onBranch={async () => {}}
                onApplied={() => {
                  if (sample.workKept().kept) setStage("held");
                }}
              />
            </>
          )}
          {stage === "fix" && (
            <RepairEditor
              key={repairReload}
              {...sample.repairDetails()}
              direct
              onBack={() => setStage("held")}
              onSubmit={async () => {
                onComplete(sample.workKept());
                setStage("done");
              }}
              onReload={async () => reloadRepair((value) => value + 1)}
            />
          )}
          {stage === "done" && (
            <section className="kx-panel kx-guided-outcome">
              <h1>Sample review complete</h1>
              <Feedback kind="success">
                {outcome.kept} edit kept · {outcome.fixed} edit fixed
              </Feedback>
              <ul className="kx-example-edits">
                <ExampleEdit field="Description" status="Kept" tone="success" note="Its rule didn't change.">
                  {guidedCheckout.keptDescription}
                </ExampleEdit>
                <ExampleEdit field="Title" status="Fixed and sent for review" tone="info"
                  note={"Now follows “" + guidedCheckout.currentRule + "”"}>
                  <del>{guidedCheckout.heldTitle}</del>{" "}
                  <ins>{sample.repairedTitle()}</ins>
                </ExampleEdit>
              </ul>
              <div className="kx-actions">
                <ActionLink to="/jira?view=practice" primary>
                  Practice with real Jira tasks
                </ActionLink>
                <Link className="text-link" to="/jira?view=agents">
                  Connect an agent
                </Link>
              </div>
            </section>
          )}
        </div>
      </div>
    </WorkspaceContext.Provider>
  );
}
