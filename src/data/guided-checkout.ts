import { normalizeQuote } from "../domain/plan-diff";
import { textDocument } from "../domain/editable-passages";
import { UserFacingError } from "../domain/workspace-errors";
import type {
  Branch,
  Coverage,
  DraftChange,
  RepairEvidence,
  ReviewChoice,
  SourceRef,
} from "../domain/workspace";
import type { workspaceRequest } from "../platform/workspace";

const task = { kind: "jira", id: "101" } as const;
const policy = { kind: "confluence", id: "102" } as const;
const taskKey = "NOVA-6";
const taskTitle = "Test payment failures";
const policyTitle = "Nova Commerce — Product Requirements";
const proposalName = "Nova checkout — eligibility and payment retry";
const date = "2026-12-06T18:00:00Z";
const signIn = "Shoppers must sign in before checkout.";
const guest = "Shoppers may check out as guests.";
const retry = "Every payment retry must reuse the original order.";
const existingDescription = "Verify checkout errors and recovery.";
const retryCheck =
  "A failed payment can be retried on the same order without a duplicate charge.";
const proposedDescription = existingDescription + "\n\n" + retryCheck;
const oldTitle = "Verify payment retries after shopper sign-in";
const proposalId = "checkout-review";
const receiptId = "checkout-publication";
const repairBaseId = "guest-checkout-rules";
const reviewBaseId = "sign-in-rules";
const repairProposalId = "checkout-title-review";

export const guidedCheckout = {
  proposalId,
  receiptId,
  suggestedTitle: "Verify guest checkout payment retries",
  approvalReason: "The original-order requirement still applies.",
  earlierRule: signIn,
  currentRule: guest,
  heldTitle: oldTitle,
  keptDescription: retryCheck,
};

export type ExampleWorkKept = { kept: number; fixed: number };

export function createGuidedCheckout() {
  let changed = false;
  let reason = "";
  let kept = false;
  let repairDraft: DraftChange = { source: task, title: "" };
  let repairRevision = 1;
  let saveId: unknown;
  let repairSent = false;

  const coverage: Coverage = {
    sources: [
      {
        source: task,
        label: taskTitle + " (" + taskKey + ")",
        status: "captured",
      },
      { source: policy, label: policyTitle, status: "captured" },
    ],
    unavailable: 0,
  };
  const repair: NonNullable<Branch["repair"]> = {
    proposalId,
    source: task,
    field: "title",
  };
  const evidence: RepairEvidence = {
    source: policy,
    earlierQuotes: [{ quote: signIn, version: "6" }],
    suggestedQuote: guest,
  };

  function observation(source: SourceRef, current: boolean) {
    if (source.kind === "jira") {
      return {
        status: "captured" as const,
        version: {
          source: task,
          key: taskKey,
          title: taskTitle,
          version: date,
          body: textDocument(
            current && kept ? proposedDescription : existingDescription,
          ),
        },
      };
    }
    return {
      status: "captured" as const,
      version: {
        source: policy,
        key: policy.id,
        title: policyTitle,
        version: current ? "7" : "6",
        body: textDocument(
          [
            "Orders must only be marked as paid after successful payment confirmation.",
            current ? guest : signIn,
            retry,
            "Payment retries must never create duplicate charges.",
          ].join("\n\n"),
        ),
      },
    };
  }

  function preview() {
    const cite = {
      required: true,
      label: policyTitle,
      source: policy,
      savedVersion: "6",
      version: changed ? "7" : "6",
    };
    const target = { source: task, label: taskTitle, taskKey, conflict: false };
    const title: ReviewChoice = {
      ...target,
      id: "title",
      field: "title",
      base: taskTitle,
      current: taskTitle,
      proposed: oldTitle,
      available: !changed,
      evidence: "title-requirement",
      ...(changed && { hold: "evidence_changed" }),
      citations: [
        {
          ...cite,
          quote: signIn,
          status: changed ? "changed" : "current",
          ...(changed && { currentQuote: guest }),
        },
      ],
    };
    const description: ReviewChoice = {
      ...target,
      id: "description",
      field: "body",
      base: existingDescription,
      current: existingDescription,
      proposed: proposedDescription,
      available: true,
      evidence: "retry-requirement",
      citations: [{ ...cite, quote: retry, status: "current" }],
    };
    return {
      name: proposalName,
      branchName: "Nova checkout review",
      agentProposal: true,
      agentName: "Codex",
      createdAt: date,
      choices: kept ? [title] : [title, description],
      unavailable: 0,
      checkpointId: reviewBaseId,
    };
  }

  function repairDetails() {
    const branch: Branch & { repair: typeof repair } = {
      id: "checkout-title-fix",
      name: "Fix checkout title",
      checkpointId: repairBaseId,
      createdAt: date,
      revision: repairRevision,
      repair,
    };
    return {
      branch,
      checkpointId: repairBaseId,
      coverage,
      target: {
        saved: observation(task, true),
        current: observation(task, true),
      },
      previous: repairDraft,
      evidence,
    };
  }

  // This adapter is deliberately closed over sample records. Unsupported actions
  // fail here and cannot fall through to the connected workspace.
  const request: typeof workspaceRequest = async <T>(
    action: string,
    payload = {},
  ) => {
    const body: Record<string, unknown> = payload;
    return perform(action, body) as T;
  };

  function perform(action: string, body: Record<string, unknown>) {
    switch (action) {
      case "previewProposal":
        return preview();
      case "compare": {
        const source = body.source as SourceRef | undefined;
        if (!source || (source.id !== task.id && source.id !== policy.id))
          throw new UserFacingError("Choose a task or page from this example.");
        return {
          saved: observation(source, body.baseId === repairBaseId),
          current: observation(source, changed),
        };
      }
      case "approve": {
        const selection = body.selection as
          Array<{ id: string; evidence: string }> | undefined;
        if (
          !changed ||
          selection?.length !== 1 ||
          selection[0].id !== "description" ||
          selection[0].evidence !== "retry-requirement" ||
          typeof body.reason !== "string" ||
          !body.reason.trim()
        )
          throw new UserFacingError(
            "Approve the description using the payment retry rule.",
          );
        reason = body.reason;
        return { id: receiptId };
      }
      case "publication":
        return {
          id: receiptId,
          proposalName,
          proposalId,
          reason,
          approvedAt: date,
          heldAtApproval: 1,
          canContinue: !!reason,
          steps: [
            {
              index: 0,
              source: task,
              taskKey,
              label: taskTitle,
              field: "body",
              fieldCount: 1,
              status: kept ? "applied" : "pending",
              ...(kept
                ? { verifiedChanges: [{ field: "body", value: proposedDescription }] }
                : { approvedChanges: [{ field: "body", current: existingDescription, value: proposedDescription }] }),
            },
          ],
        };
      case "publishNext":
        if (!reason)
          throw new UserFacingError(
            "Approve the description before publishing.",
          );
        kept = true;
        return { done: true, status: "applied" };
      case "repair":
        if (!kept || body.fieldId !== "title")
          throw new UserFacingError(
            "Keep the payment retry edit before fixing the title.",
          );
        return { id: repairDetails().branch.id };
      case "saveDraft": {
        const change = body.change as DraftChange | undefined;
        if (
          !kept ||
          body.branchId !== repairDetails().branch.id ||
          change?.source?.kind !== "jira" ||
          change.source.id !== task.id ||
          change.body !== undefined ||
          change.priorityId !== undefined ||
          !change.title?.trim() ||
          change.title.trim() === oldTitle
        )
          throw new UserFacingError(
            "Write a new title for the guest checkout rule.",
          );
        if (
          !change.citations?.title?.some(
            ({ source, quote, required }) =>
              required &&
              source.kind === "confluence" &&
              source.id === policy.id &&
              normalizeQuote(quote) === normalizeQuote(guest),
          )
        )
          throw new UserFacingError(
            "Pick the guest checkout rule for this title.",
          );
        if (saveId === body.requestId) return { revision: repairRevision };
        if (body.expectedRevision !== repairRevision)
          throw new UserFacingError("Open the saved fix and try again.");
        repairDraft = change;
        saveId = body.requestId;
        return { revision: ++repairRevision };
      }
      case "submitProposal":
        if (
          body.branchId !== repairDetails().branch.id ||
          repairRevision < 2 ||
          body.expectedRevision !== repairRevision
        )
          throw new UserFacingError(
            "Save a title that cites the guest checkout rule.",
          );
        repairSent = true;
        return { id: repairProposalId };
      case "timeline":
        return {
          entries: [
            { at: date, title: "Codex proposed two edits" },
            ...(changed
              ? [
                  {
                    at: date,
                    title: "Title held after the sign-in rule changed",
                  },
                ]
              : []),
            ...(reason ? [{ at: date, title: "Description approved" }] : []),
            ...(kept
              ? [{ at: date, title: "Description kept in the example" }]
              : []),
            ...(repairSent
              ? [{ at: date, title: "Title fix sent for review" }]
              : []),
          ],
        };
      default:
        throw new UserFacingError(
          "That action is unavailable in this example.",
        );
    }
  }

  return {
    request,
    changeRequirement: () => {
      changed = true;
    },
    repairDetails,
    repairedTitle: () => repairDraft.title ?? "",
    workKept: (): ExampleWorkKept => ({
      kept: Number(kept),
      fixed: Number(repairSent),
    }),
  };
}
