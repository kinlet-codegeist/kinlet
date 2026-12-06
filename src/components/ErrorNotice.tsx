import { useState } from "react";
import {
  diagnosticReference,
  UserFacingError,
  WorkspaceRequestError,
  type Failure,
} from "../domain/workspace-errors";

export type UiError = { message: string; reference?: string };

export function failureNotice(failure: Failure, action: string): UiError {
  if ("message" in failure) return failure;
  return {
    message: "Kinlet couldn't " + action + ". Try again.",
    reference: failure.reference,
  };
}

export function projectError(
  error: unknown,
  action = "complete this step",
): UiError {
  if (error instanceof UserFacingError) return { message: error.message };
  if (error instanceof WorkspaceRequestError)
    return failureNotice(error.failure, action);
  const reference = diagnosticReference();
  console.warn("[Kinlet]", reference, action);
  return failureNotice({ reference }, action);
}

export function CopyReference({ reference }: { reference: string }) {
  const [feedback, setFeedback] = useState("");
  async function copy() {
    try {
      await navigator.clipboard.writeText(reference);
      setFeedback("Reference copied.");
    } catch {
      setFeedback("Couldn't copy the reference. Try again.");
    }
  }

  return (
    <span className="kx-copy-reference">
      <button
        type="button"
        className="text-link kx-copy-reference-button"
        onClick={copy}
      >
        Copy reference
      </button>
      <span role="status">{feedback}</span>
    </span>
  );
}

export function ErrorNotice({ error }: { error: UiError | string }) {
  if (typeof error === "string") return <>{error}</>;
  return (
    <>
      {error.message}
      {error.reference && (
        <>
          {" "}
          <CopyReference key={error.reference} reference={error.reference} />
        </>
      )}
    </>
  );
}
