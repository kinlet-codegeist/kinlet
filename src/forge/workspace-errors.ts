import {
  diagnosticReference,
  UserFacingError,
  type Failure,
} from "../domain/workspace-errors";

export function requiresAtlassianConsent(error: unknown) {
  return error instanceof Error && error.name === "NEEDS_AUTHENTICATION_ERR";
}

export function reportFailure(action: string, error: unknown): Failure {
  if (error instanceof UserFacingError) return { message: error.message };
  const reference = diagnosticReference();
  console.error("[Kinlet]", reference, action, error);
  return { reference };
}
