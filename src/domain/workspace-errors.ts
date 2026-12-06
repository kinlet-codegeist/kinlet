/** Use only for messages written for Kinlet users, never upstream error text. */
export class UserFacingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UserFacingError";
  }
}

export type Failure = { message: string } | { reference: string };

export type WorkspaceFailure = { kinletFailure: Failure };

export class WorkspaceRequestError extends Error {
  constructor(readonly failure: Failure) {
    super("message" in failure ? failure.message : "Kinlet request failed.");
    this.name = "WorkspaceRequestError";
  }
}

export function unwrapWorkspaceResult<T>(result: T | WorkspaceFailure): T {
  if (result && typeof result === "object" && "kinletFailure" in result)
    throw new WorkspaceRequestError(result.kinletFailure as Failure);
  return result;
}

export function diagnosticReference() {
  return "KINLET-" + crypto.randomUUID().slice(0, 8).toUpperCase();
}
