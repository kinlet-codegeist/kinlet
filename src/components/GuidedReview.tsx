import { useState } from "react";
import { Link } from "react-router-dom";
import { Button, PageTitle } from "./ui";
import { Feedback, Panel, Status } from "./ProjectUI";

export function GuidedReview() {
  const [step, setStep] = useState(0);
  const [keep, setKeep] = useState(false);
  const [replacement, setReplacement] = useState("");
  return (
    <>
      <PageTitle
        title="Practice a checkout review"
        description="Sample exercise in your browser"
        actions={
          <Link className="text-link" to="/jira?view=help">
            Back to help
          </Link>
        }
      />
      <Panel
        title={
          [
            "Start with a draft",
            "Review the changed rule",
            "Repair the held title",
            "Check the result",
          ][step]
        }
        action={<Status tone="info">Step {step + 1} of 4</Status>}
      >
        {step === 0 && (
          <>
            <p>
              Nova Commerce requires shoppers to sign in before paying. Codex
              drafts a test title for that rule and a separate payment retry
              check.
            </p>
            <p>The team now wants shoppers to pay as guests.</p>
            <div className="kx-actions">
              <Button variant="primary" onClick={() => setStep(1)}>
                See the requirement change
              </Button>
            </div>
          </>
        )}
        {step === 1 && (
          <>
            <div className="kx-diff">
              <div>
                <h3>Saved requirement</h3>
                <p>Shoppers must sign in before checkout.</p>
              </div>
              <div>
                <h3>Current requirement</h3>
                <p>Shoppers may check out as guests.</p>
              </div>
            </div>
            <Feedback>
              The sign-in test title is on hold. The payment retry requirement
              still says to reuse the original order.
            </Feedback>
            <label className="kx-check">
              <input
                type="checkbox"
                checked={keep}
                onChange={(event) => setKeep(event.target.checked)}
              />{" "}
              Keep the retry check
            </label>
            <div className="kx-actions">
              <Button
                variant="primary"
                disabled={!keep}
                onClick={() => setStep(2)}
              >
                Keep the check and repair the title
              </Button>
            </div>
          </>
        )}
        {step === 2 && (
          <>
            <p>
              Update the test title to reflect guest checkout. The retry check
              is protected during this repair.
            </p>
            <label className="kx-field">
              Replacement title
              <input
                value={replacement}
                onChange={(event) => setReplacement(event.target.value)}
                maxLength={255}
              />
            </label>
            <div className="kx-actions">
              <Button
                onClick={() =>
                  setReplacement("Verify shoppers may check out as guests")
                }
              >
                Use the sample title
              </Button>
              <Button
                variant="primary"
                disabled={!replacement.trim()}
                onClick={() => setStep(3)}
              >
                See the result
              </Button>
            </div>
          </>
        )}
        {step === 3 && (
          <>
            <Feedback kind="success">Sample review complete.</Feedback>
            <ul className="kx-list">
              <li>Retry check kept · reuse the original order</li>
              <li>Title revised · {replacement}</li>
            </ul>
            <div className="kx-actions">
              <Link className="text-link" to="/jira?view=help">
                Back to help
              </Link>
              <Button
                onClick={() => {
                  setStep(0);
                  setKeep(false);
                  setReplacement("");
                }}
              >
                Restart example
              </Button>
            </div>
          </>
        )}
      </Panel>
    </>
  );
}
