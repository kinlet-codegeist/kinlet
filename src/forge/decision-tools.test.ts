import { afterEach, describe, expect, it, vi } from "vitest";
import { textDocument } from "../domain/ticket-draft";
import { readDecisionContext } from "./decision-tools";

const requests = vi.hoisted(() => ({
  jira: vi.fn(),
  confluence: vi.fn(),
  graph: vi.fn(),
  sql: vi.fn(),
}));
vi.mock("@forge/api", () => ({
  default: {
    asUser: () => ({
      requestJira: requests.jira,
      requestConfluence: requests.confluence,
      requestTeamworkGraph: requests.graph,
    }),
  },
  route: (parts: TemplateStringsArray, ...values: string[]) =>
    parts
      .map(
        (part, index) =>
          part +
          (index < values.length ? encodeURIComponent(values[index]) : ""),
      )
      .join(""),
}));

vi.mock("@forge/sql", () => ({
  default: {
    prepare: (query: string) => ({
      bindParams: (...parameters: string[]) => ({
        execute: () => requests.sql(query, parameters),
      }),
    }),
  },
}));

const cloudId = "124fabc2-c7ef-4432-917d-1d9c7db41d7d";
const invocation = { installContext: "ari:cloud:jira::site/" + cloudId };
const requestId = "432cab23-7353-43e9-8d1e-8b56075748a2";
const created = "2026-11-19T12:00:00Z";
const issue = {
  id: "103",
  key: "NOVA-6",
  self: "https://team.atlassian.net/rest/api/3/issue/103",
  fields: {
    summary: "Checkout",
    project: { id: "42" },
    description: textDocument("Let guests pay."),
    attachment: [
      {
        id: 9,
        filename: "kinlet-review-11-v6-" + requestId + ".json",
        size: 500,
        created,
        author: { displayName: "Reviewer" },
      },
    ],
  },
};
const receipt = {
  format: "kinlet.review.v2",
  issueId: issue.id,
  cloudId,
  checkpointId: "11",
  fromVersion: 5,
  version: 6,
  pageId: "7",
  requestId,
  decision: { outcome: "kept", reason: "The plan required an account." },
  wording: { summary: "Checkout", description: "Require an account." },
};
function mockJira(record = receipt) {
  requests.sql.mockResolvedValue({ rows: [] });
  requests.jira.mockImplementation(async (path) =>
    Response.json(path.includes("/attachment/content/") ? record : issue),
  );
}
afterEach(() => vi.resetAllMocks());

describe("Kinlet decision tool", () => {
  it("returns the saved decision, newer plan and goals from the invoking user's APIs", async () => {
    mockJira();
    requests.confluence.mockResolvedValue(
      Response.json({
        id: "7",
        status: "current",
        title: "Checkout plan",
        version: { number: 7 },
      }),
    );
    requests.graph.mockResolvedValue(
      Response.json({
        data: {
          jiraWorkItemGoals: {
            edges: [
              {
                node: {
                  id: "goal-1",
                  name: "Reduce checkout abandonment",
                  url: "https://home.atlassian.com/goal/123",
                },
              },
            ],
            pageInfo: { hasNextPage: false },
          },
        },
      }),
    );
    const result = JSON.parse(
      await readDecisionContext({ issueKey: " nova-6 " }, invocation),
    );
    expect(result.ticket).toMatchObject({
      key: "NOVA-6",
      description: "Let guests pay.",
    });
    expect(result.decision).toMatchObject({
      status: "available",
      sourceUrl: "https://team.atlassian.net/rest/api/3/attachment/content/9",
      reason: receipt.decision.reason,
      changedTicketFields: ["description"],
      reviewedPlan: { status: "newer_version_published", currentVersion: 7 },
    });
    expect(result.linkedGoals.goals[0].name).toBe(
      "Reduce checkout abandonment",
    );
    expect(requests.graph).toHaveBeenCalledWith(
      expect.stringContaining("query Kinlet_TicketGoals"),
      {
        issue: "ari:cloud:jira:" + cloudId + ":issue/103",
      },
      "Kinlet_TicketGoals",
      undefined,
      { "X-Query-Context": "ari:cloud:platform::site/" + cloudId },
    );
  });

  it("keeps a denied ticket from exposing any decision, plan or goal", async () => {
    requests.jira.mockResolvedValue(new Response(null, { status: 403 }));
    const result = JSON.parse(
      await readDecisionContext({ issueKey: "NOVA-6" }, invocation),
    );
    expect(result).toEqual({ error: expect.stringContaining("your account") });
    expect(requests.jira).toHaveBeenCalledTimes(1);
    expect(requests.confluence).not.toHaveBeenCalled();
    expect(requests.graph).not.toHaveBeenCalled();
  });

  it("validates the saved decision against the site even when given a specific attachment ID", async () => {
    mockJira({ ...receipt, cloudId: "other-site" });
    requests.graph.mockRejectedValue(new Error("Graph denied"));
    const result = JSON.parse(
      await readDecisionContext(
        { issueKey: "NOVA-6", decisionId: "9" },
        invocation,
      ),
    );
    expect(result.decision).toEqual({ status: "unavailable" });
    expect(result.linkedGoals).toEqual({ status: "unavailable" });
    expect(requests.confluence).not.toHaveBeenCalled();
  });

  it("returns a readable Jira decision when the plan is restricted and Graph is unavailable", async () => {
    mockJira();
    requests.confluence.mockResolvedValue(new Response(null, { status: 403 }));
    requests.graph.mockResolvedValue(
      Response.json({ errors: [{ message: "Permission denied" }] }),
    );
    const result = JSON.parse(
      await readDecisionContext({ issueKey: "NOVA-6" }, invocation),
    );
    expect(result.decision.reason).toBe(receipt.decision.reason);
    expect(result.decision.reviewedPlan).toEqual({ status: "unavailable" });
    expect(result.linkedGoals).toEqual({ status: "unavailable" });
  });
});

const publishedTask = { kind: "jira", id: issue.id };
const publishedReason = "Guest checkout now supports payment recovery.";
const approvedPublication = {
  id: "publication-a",
  approver: "reviewer",
  approvedAt: created,
  reason: publishedReason,
  steps: [
    {
      source: publishedTask, status: "applied", fields: ["body"],
      desired: { source: publishedTask, body: "Describe payment recovery." },
      citations: [{ source: { kind: "confluence", id: "7" }, quote: "Guests can retry payment.", required: true }],
    },
    { source: publishedTask, status: "pending", fields: ["priority"], desired: { source: publishedTask } },
    { source: { kind: "jira", id: "104" }, status: "applied", fields: ["title"], desired: {} },
  ],
};

it("returns NOVA-6 verified fields, readable quotes and reason using one bounded SQL query", async () => {
  mockJira();
  requests.sql.mockResolvedValue({ rows: [{ payload: JSON.stringify(approvedPublication) }] });
  requests.confluence.mockResolvedValue(Response.json({ id: "7", status: "current", version: { number: 3 } }));

  const result = JSON.parse(await readDecisionContext({ issueKey: "NOVA-6" }, invocation));

  expect(result.decision).toMatchObject({
    id: "publication-a", status: "available", reason: publishedReason,
    reviewedAt: created, reviewedBy: "reviewer", changedTicketFields: ["description"],
    publishedFields: [{ field: "description", quotedRequirements: [{ quote: "Guests can retry payment." }] }],
  });
  expect(requests.jira).toHaveBeenCalledTimes(1);
  expect(requests.sql).toHaveBeenCalledExactlyOnceWith(
    expect.stringMatching(/ORDER BY ordered_at DESC, id DESC\s+LIMIT 1/),
    ["42", ...["applied", "already_present"].map((status) => JSON.stringify({ source: publishedTask, status }))],
  );
});

it("returns no saved decision with neither a verified publication nor an attachment", async () => {
  requests.jira.mockResolvedValue(Response.json({ ...issue, fields: { ...issue.fields, attachment: [] } }));
  requests.sql.mockResolvedValue({ rows: [] });
  const result = JSON.parse(await readDecisionContext({ issueKey: "NOVA-6" }, invocation));
  expect(result.decision).toEqual({ status: "no_saved_decision" });
});

it("omits the quote and source identity of an unreadable requirement from a verified publication", async () => {
  mockJira();
  requests.sql.mockResolvedValue({ rows: [{ payload: JSON.stringify(approvedPublication) }] });
  requests.confluence.mockResolvedValue(new Response(null, { status: 403 }));
  const result = JSON.parse(await readDecisionContext({ issueKey: "NOVA-6" }, invocation));
  expect(result.decision).toMatchObject({
    reason: publishedReason,
    publishedFields: [{ field: "description", quotedRequirements: [] }],
  });
});
