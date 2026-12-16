import { unwrapWorkspaceResult, type WorkspaceFailure } from "../domain/workspace-errors";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { handler } from "./workspace-api";
import { authorizeProject } from "./workspace-resolver";
import { submitWorkspaceProposal } from "./workspace-publication";
import * as workspaceStore from "./workspace-store";
import { captureAutomaticSource } from "./workspace-tracking-capture";
import {
  confluenceTrackingEvent,
  jiraTrackingEvent,
  reconcileAllTracking,
} from "./workspace-tracking";
import {
  toolReadContext,
  toolSaveDraft,
  toolSubmitProposal,
} from "./workspace-runs";

const fixture = vi.hoisted(() => ({
  db: null as DatabaseSync | null,
  jira: vi.fn(),
  confluence: vi.fn(),
  appContext: vi.fn(),
  sqlRequests: 0,
}));
vi.mock("@forge/sql", () => ({
  default: {
    prepare(query: string) {
      let args: Array<string | number> = [];
      return {
        bindParams(...params: Array<string | number>) {
          args = params;
          return this;
        },
        async execute() {
          fixture.sqlRequests++;
          if (/\bLIMIT\s+\?/i.test(query))
            throw new Error("Forge SQL does not accept a parameter in LIMIT");
          const statement = fixture.db!.prepare(query);
          if (query.startsWith("SELECT") || query.startsWith("WITH "))
            return { rows: statement.all(...args) };
          return { rows: { affectedRows: statement.run(...args).changes } };
        },
      };
    },
  },
  migrationRunner: {
    enqueue() {
      return this;
    },
    async run() {
      return [];
    },
  },
}));
vi.mock("@forge/api", () => ({
  default: {
    asUser: () => ({
      requestJira: fixture.jira,
      requestConfluence: fixture.confluence,
    }),
  },
  getAppContext: fixture.appContext,
  route: (parts: TemplateStringsArray, ...values: string[]) =>
    parts
      .map(
        (part, i) =>
          part + (i < values.length ? encodeURIComponent(values[i]) : ""),
      )
      .join(""),
}));
vi.mock("@forge/resolver", () => ({
  default: class {
    handlers = new Map<string, (request: unknown) => Promise<unknown>>();
    define(name: string, operation: (request: unknown) => Promise<unknown>) {
      this.handlers.set(name, operation);
    }
    getDefinitions() {
      return (payload: {
        call: { functionKey: string; payload: unknown };
        context: unknown;
      }) =>
        this.handlers.get(payload.call.functionKey)!({
          payload: payload.call.payload,
          context: payload.context,
        });
    }
  },
}));

const ticket = { kind: "jira", id: "101" };
const page = { kind: "confluence" as const, id: "201" };
const adf = (text: string) => ({
  version: 1,
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});
let allowedPage: boolean, admin: boolean, canEdit: boolean;
let canBrowseOther: boolean;
let jiraAdmin: boolean;
let jiraTitle: string, pageTitle: string, pageVersion: number;
let jiraBody: ReturnType<typeof adf>, pageBody: ReturnType<typeof adf>;
let failPage: boolean;
const writes: string[] = [];
const current = "/wiki/api/v2/pages/201";
const sourceIssue = "/rest/api/3/issue/101";
const context = (user = "reviewer", project = "99") => ({
  accountId: user,
  extension: {
    project: { id: project, key: project === "99" ? "PAY" : "OPS" },
  },
});
function send<T = any>(
  key: string,
  payload: Record<string, unknown> = {},
  user?: string,
  project?: string,
): Promise<T> {
  return handler({
    context: context(user, project),
    call: { functionKey: "workspace." + key, payload },
  }).then((result) => unwrapWorkspaceResult(result) as T);
}

beforeEach(() => {
  fixture.appContext.mockReturnValue({});
  fixture.db?.close();
  fixture.db = new DatabaseSync(":memory:");
  fixture.sqlRequests = 0;
  fixture.db.function("JSON_UNQUOTE", (value) => {
    // SQLite extracts JSON booleans as integers. Forge SQL uses JSON text.
    if (value === 1) return "true";
    if (value === 0) return "false";
    return value;
  });
  fixture.db.function("JSON_CONTAINS", (payload, candidate, path) => {
    function contains(target: unknown, lookup: unknown): boolean {
      if (Array.isArray(lookup))
        return Array.isArray(target) && lookup.every((item) => target.some((value) => contains(value, item)));
      if (Array.isArray(target)) return target.some((value) => contains(value, lookup));
      if (lookup && typeof lookup === "object")
        return !!target && typeof target === "object" &&
          Object.entries(lookup).every(([key, value]) => contains((target as Record<string, unknown>)[key], value));
      return target === lookup;
    }
    expect(path).toBe("$.steps");
    return Number(contains(JSON.parse(String(payload)).steps, JSON.parse(String(candidate))));
  });
  fixture.db.function("JSON_LENGTH", (value) =>
    typeof value === "string" ? JSON.parse(value).length : null,
  );
  fixture.db.exec(
    `CREATE TABLE kinlet_workspace(project_id TEXT, kind TEXT, id TEXT, group_id TEXT, seq INTEGER, ordered_at TEXT, payload TEXT, PRIMARY KEY(project_id,kind,id))`,
  );
  allowedPage = true;
  admin = true;
  jiraAdmin = false;
  canEdit = true;
  canBrowseOther = true;
  jiraTitle = "Checkout";
  pageTitle = "Checkout plan";
  pageVersion = 1;
  jiraBody = adf("Allow guests.");
  pageBody = adf("Checkout plan text.");
  failPage = false;
  writes.length = 0;
  fixture.jira.mockImplementation(
    async (path: string, request?: RequestInit) => {
      if (path.includes("mypermissions"))
        return Response.json({
          permissions: {
            BROWSE_PROJECTS: {
              havePermission: !path.includes("projectId=98") || canBrowseOther,
            },
            ADMINISTER_PROJECTS: { havePermission: admin },
            ADMINISTER: { havePermission: jiraAdmin && path.includes("ADMINISTER_PROJECTS,ADMINISTER") },
            EDIT_ISSUES: { havePermission: canEdit },
          },
        });
      if (path.startsWith(sourceIssue) && request?.method === "PUT") {
        writes.push("Jira");
        const fields = JSON.parse(String(request.body)).fields;
        if (fields.summary !== undefined) jiraTitle = fields.summary;
        if (fields.description !== undefined) jiraBody = fields.description;
        return new Response(null, { status: 204 });
      }
      if (path === "/rest/api/3/project/PAY")
        return Response.json({ id: "99", key: "PAY" });
      if (
        path.startsWith("/rest/api/3/issue/102?") ||
        path.startsWith("/rest/api/3/issue/OPS-1?")
      )
        return canBrowseOther
          ? Response.json({
              id: "102",
              key: "OPS-1",
              fields: {
                project: { id: "98" },
                summary: "Operations checkout check",
                description: adf("Check recovery."),
                updated: "2026-11-19T12:00:00Z",
                status: { name: "Open" },
              },
            })
          : new Response(null, { status: 403 });
      if (
        path.startsWith(sourceIssue) ||
        path.startsWith("/rest/api/3/issue/PAY-1?")
      )
        return Response.json({
          id: "101",
          key: "PAY-1",
          fields: {
            project: { id: "99" },
            summary: jiraTitle,
            description: jiraBody,
            updated: "2026-11-19T12:00:00Z",
            priority: { id: "3", name: "Medium" },
            issuelinks: [
              {
                type: { name: "Relates", outward: "relates to" },
                outwardIssue: { id: "102", key: "OPS-1" },
              },
            ],
          },
        });
      return new Response(null, { status: 404 });
    },
  );
  fixture.confluence.mockImplementation(
    async (path: string, request?: RequestInit) => {
      if (!allowedPage || !path.startsWith(current))
        return new Response(null, { status: 403 });
      if (path.endsWith("/operations"))
        return Response.json({
          operations: canEdit
            ? [{ operation: "update", targetType: "page" }]
            : [],
        });
      if (request?.method === "PUT") {
        writes.push("Confluence");
        const payload = JSON.parse(String(request.body));
        expect(payload.version.number).toBe(pageVersion + 1);
        if (failPage) return new Response(null, { status: 503 });
        pageTitle = payload.title;
        pageBody = JSON.parse(payload.body.value);
        pageVersion++;
        return new Response(null, { status: 200 });
      }
      return Response.json({
        id: "201",
        status: "current",
        title: pageTitle,
        version: { number: pageVersion },
        body: {
          atlas_doc_format: {
            value: JSON.stringify(pageBody),
          },
        },
      });
    },
  );
});

async function savedBranch() {
  const checkpointId = crypto.randomUUID(),
    branchId = crypto.randomUUID();
  await send("saveScope", { issues: ["PAY-1"], pages: ["201"], revision: 0 });
  await send("capture", { requestId: checkpointId, name: "Before launch" });
  await send("createBranch", {
    requestId: branchId,
    checkpointId,
    name: "Guest checkout",
  });
  return { checkpointId, branchId };
}

async function save(
  branchId: string,
  rev: number,
  source: typeof ticket,
  title: string,
  requestId = crypto.randomUUID(),
) {
  return send("saveDraft", {
    branchId,
    expectedRevision: rev,
    requestId,
    change: { source, title },
  });
}

describe("shared project workspace", () => {
  it("returns only a diagnostic reference for unexpected resolver failures", async () => {
    const raw = new TypeError("SQL failed in the internal workspace resolver");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    fixture.jira.mockRejectedValueOnce(raw);
    try {
      const result = await handler({
        context: context(),
        call: { functionKey: "workspace.load", payload: {} },
      }) as WorkspaceFailure;
      const failure = result.kinletFailure;
      expect(result).toEqual({
        kinletFailure: { reference: expect.stringMatching(/^KINLET-[A-F0-9]{8}$/) },
      });
      expect(log).toHaveBeenCalledWith(
        "[Kinlet]", "reference" in failure ? failure.reference : undefined, "workspace.load", raw,
      );
    } finally {
      log.mockRestore();
    }
  });

  it("reports the current tracking failure without exposing legacy error text", async () => {
    await workspaceStore.projectStore("99").insert("tracking", "current", {
      enabled: true,
      owner: "reviewer",
      phase: "issues",
      lastError: "SQL: legacy tracking details",
    });
    expect(await send("trackingStatus")).toEqual({
      enabled: true,
      phase: "issues",
      syncFailure: { message: "Kinlet couldn't sync this project. Try again." },
    });

    const jira = fixture.jira.getMockImplementation()!;
    fixture.jira.mockImplementation(async (path, request) => {
      if (path.startsWith("/rest/api/3/search/jql"))
        return Response.json({ issues: [{ id: ticket.id }], isLast: true });
      return jira(path, request);
    });
    const storage = vi
      .spyOn(workspaceStore, "workspacePayloadBytes")
      .mockResolvedValueOnce(64 * 1024 * 1024);
    try {
      await send("retryTracking");
      expect(await send("trackingStatus")).toMatchObject({
        syncFailure: {
          message:
            "Automatic history reached its storage safety limit. Tracking cannot save new versions until workspace storage is reduced.",
        },
      });
      expect((await send("checkpointHistory")).checkpoints).toEqual([]);
    } finally {
      storage.mockRestore();
    }
  });

  it("reconciles more than twenty Jira tasks and five pages across cursors", async () => {
    const jira = fixture.jira.getMockImplementation()!;
    const issues = Array.from({ length: 21 }, (_, i) => String(1001 + i));
    const pages = Array.from({ length: 6 }, (_, i) => String(2001 + i));
    fixture.jira.mockImplementation(
      async (path: string, request?: RequestInit) => {
        if (path.startsWith("/rest/api/3/search/jql")) {
          const offset = Number(
            new URL(path, "https://jira.test").searchParams.get(
              "nextPageToken",
            ) ?? 0,
          );
          const next =
            offset + 10 < issues.length ? String(offset + 10) : undefined;
          return Response.json({
            issues: issues.slice(offset, offset + 10).map((id) => ({ id })),
            isLast: !next,
            ...(next && { nextPageToken: next }),
          });
        }
        if (path === "/rest/api/3/project/99")
          return Response.json({ key: "PAY" });
        const match = path.match(/^\/rest\/api\/3\/issue\/(\d+)\?/);
        if (match && issues.includes(match[1]))
          return Response.json({
            id: match[1],
            key: `PAY-${match[1]}`,
            fields: {
              project: { id: "99" },
              summary: `Issue ${match[1]}`,
              description: adf("Test"),
              updated: "2026-11-24T12:00:00.000Z",
            },
          });
        return jira(path, request);
      },
    );
    fixture.confluence.mockImplementation(async (path: string) => {
      if (path.startsWith("/wiki/api/v2/spaces?"))
        return Response.json({ results: [{ id: "202" }] });
      if (path.startsWith("/wiki/api/v2/spaces/202/pages?"))
        return Response.json({
          results: pages.map((id) => ({ id })),
          _links: {},
        });
      const match = path.match(/^\/wiki\/api\/v2\/pages\/(\d+)/);
      if (match && pages.includes(match[1]))
        return Response.json({
          id: match[1],
          status: "current",
          title: `Page ${match[1]}`,
          version: { number: 1 },
          body: { atlas_doc_format: { value: JSON.stringify(adf("Test")) } },
        });
      return new Response(null, { status: 404 });
    });
    await send("enableTracking");
    await reconcileAllTracking();
    const first = await send("checkpointHistory");
    const second = await send("checkpointHistory", { cursor: first.next });
    expect(first.checkpoints).toHaveLength(25);
    expect(second.checkpoints).toHaveLength(2);
    expect(await send("trackingStatus")).toMatchObject({
      phase: "issues",
      lastSuccessfulSync: expect.any(String),
    });
  });
  it("completes Jira-only tracking and preserves errors for connected Confluence", async () => {
    const jira = fixture.jira.getMockImplementation()!;
    fixture.jira.mockImplementation(
      async (path: string, request?: RequestInit) => {
        if (path.startsWith("/rest/api/3/search/jql"))
          return Response.json({ issues: [{ id: "101" }], isLast: true });
        if (path === "/rest/api/3/project/99")
          return Response.json({ key: "PAY" });
        return jira(path, request);
      },
    );
    fixture.confluence.mockClear();
    fixture.confluence.mockImplementation(
      async () => new Response(null, { status: 403 }),
    );
    const jiraContext = { toString: () => "ari:cloud:jira::site/test" };
    const confluenceContext = {
      toString: () => "ari:cloud:confluence::site/test",
    };
    fixture.appContext.mockReturnValue({
      installation: { contexts: [jiraContext] },
    });
    await send("enableTracking");
    expect(await send("trackingStatus")).toMatchObject({
      phase: "issues",
      lastSuccessfulSync: expect.any(String),
      lastSyncCounts: { issues: 1, pages: 0, additional: 0 },
    });
    expect(fixture.confluence).not.toHaveBeenCalled();
    expect((await send("checkpointHistory")).checkpoints).toHaveLength(1);

    fixture.appContext.mockReturnValue({
      installation: { contexts: [jiraContext, confluenceContext] },
    });
    await send("retryTracking");
    await send("retryTracking");
    expect(await send("trackingStatus")).toMatchObject({
      phase: "pages",
      syncFailure: {
        message: "The tracking account can't open Confluence. Restore its access, then select Check for changes.",
      },
    });

    fixture.appContext.mockReturnValue({
      installation: { contexts: [jiraContext] },
    });
    await send("retryTracking");
    const recovered = await send("trackingStatus");
    expect(recovered).toMatchObject({
      phase: "issues",
      lastSyncCounts: { issues: 1, pages: 0, additional: 0 },
    });
    expect(recovered.syncFailure).toBeUndefined();
    expect((await send("checkpointHistory")).checkpoints).toHaveLength(1);
  });

  it("reconciles bounded Jira and Confluence pages, retaining prior versions without duplicates", async () => {
    const jira = fixture.jira.getMockImplementation()!;
    const confluence = fixture.confluence.getMockImplementation()!;
    fixture.jira.mockImplementation(
      async (path: string, request?: RequestInit) => {
        if (path.startsWith("/rest/api/3/search/jql"))
          return Response.json({ issues: [{ id: "101" }], isLast: true });
        if (path === "/rest/api/3/project/99")
          return Response.json({ key: "PAY" });
        return jira(path, request);
      },
    );
    fixture.confluence.mockImplementation(
      async (path: string, request?: RequestInit) => {
        if (path.startsWith("/wiki/api/v2/spaces?"))
          return Response.json({ results: [{ id: "202" }] });
        if (path.startsWith("/wiki/api/v2/spaces/202/pages?"))
          return Response.json({ results: [{ id: "201" }], _links: {} });
        return confluence(path, request);
      },
    );
    await send("enableTracking");
    await reconcileAllTracking();
    expect(await send("trackingStatus")).toMatchObject({
      enabled: true,
      phase: "issues",
      lastSuccessfulSync: expect.any(String),
    });
    expect((await send("checkpointHistory")).checkpoints).toHaveLength(2);
    await jiraTrackingEvent({
      issue: { id: "101", fields: { project: { id: "99" } } },
    });
    expect((await send("checkpointHistory")).checkpoints).toHaveLength(2);
    pageVersion++;
    pageBody = adf("Event policy update.");
    await confluenceTrackingEvent({
      content: { id: "201", space: { id: "202" } },
    });
    expect((await send("checkpointHistory")).checkpoints).toHaveLength(3);
    await send("retryTracking");
    pageVersion++;
    pageBody = adf("Updated policy.");
    await send("retryTracking");
    await send("retryTracking");
    expect((await send("checkpointHistory")).checkpoints).toHaveLength(4);
    await send("disableTracking");
    expect(await send("trackingStatus")).toMatchObject({ enabled: false });
  });
  it("uses one SQL request when no scan is due and resumes hourly fallback", async () => {
    const jira = fixture.jira.getMockImplementation()!;
    fixture.jira.mockImplementation(async (path, request) =>
      path.startsWith("/rest/api/3/search/jql")
        ? Response.json({ issues: [{ id: "101" }], isLast: true })
        : jira(path, request),
    );
    fixture.appContext.mockReturnValue({
      installation: { contexts: ["ari:cloud:jira::site/test"] },
    });
    const verifyIdleTick = async () => {
      const requests = fixture.sqlRequests;
      fixture.jira.mockClear();
      await reconcileAllTracking();
      expect(fixture.sqlRequests - requests).toBe(1);
      expect(fixture.jira).not.toHaveBeenCalled();
    };

    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-11-30T12:00:00.000Z"));
      await verifyIdleTick();
      await send("enableTracking");
      vi.setSystemTime(new Date("2026-11-30T12:05:00.000Z"));
      await verifyIdleTick();
      vi.setSystemTime(new Date("2026-11-30T13:00:00.000Z"));
      await reconcileAllTracking();
      expect(await send("trackingStatus")).toMatchObject({
        lastSuccessfulSync: "2026-11-30T13:00:00.000Z",
      });
      expect((await send("checkpointHistory")).checkpoints).toHaveLength(1);
      await send("disableTracking");
      vi.setSystemTime(new Date("2026-11-30T14:00:00.000Z"));
      await verifyIdleTick();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps four tasks and one page after an idle changes scan", async () => {
    const jira = fixture.jira.getMockImplementation()!;
    fixture.jira.mockImplementation(async (path, request) => {
      if (path.startsWith("/rest/api/3/search/jql")) {
        const jql = new URL(path, "https://jira.test").searchParams.get("jql")!;
        const ids = jql.includes("updated >=") ? [] : [ticket.id, "103", "104", "105"];
        return Response.json({ issues: ids.map((id) => ({ id })), isLast: true });
      }
      if (path === "/rest/api/3/project/99") return Response.json({ key: "PAY" });
      const match = path.match(/^[/]rest[/]api[/]3[/]issue[/](10[345])[?]/);
      if (match) return Response.json({
        id: match[1], key: "PAY-" + match[1],
        fields: { project: { id: "99" }, summary: "Task", description: adf("Details"), updated: "2026-11-24T12:00:00.000Z" },
      });
      return jira(path, request);
    });
    const confluence = fixture.confluence.getMockImplementation()!;
    fixture.confluence.mockImplementation(async (path, request) => {
      if (path.startsWith("/wiki/api/v2/spaces?")) return Response.json({ results: [{ id: "30" }] });
      if (path.startsWith("/wiki/api/v2/spaces/30/pages?")) return Response.json({ results: [{ id: page.id }] });
      return confluence(path, request);
    });
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-11-30T12:00:00.000Z"));
      await send("enableTracking");
      await send("retryTracking");
      await send("retryTracking");
      expect(await send("trackingStatus")).toMatchObject({
        lastSyncCounts: { issues: 4, pages: 1 },
      });

      vi.setSystemTime(new Date("2026-11-30T13:00:00.000Z"));
      await reconcileAllTracking();
      expect(await send("trackingStatus")).toMatchObject({
        lastSuccessfulSync: "2026-11-30T13:00:00.000Z",
        lastSyncCounts: { issues: 4, pages: 1 },
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("checks only changed Jira tasks hourly and reads every source daily", async () => {
    const jira = fixture.jira.getMockImplementation()!;
    const searches: string[] = [];
    let changed: string[] = [];
    let moreChanges = false;
    const issues = ["101", "1001", "1002", "1003"];
    fixture.jira.mockImplementation(async (path: string, request?: RequestInit) => {
      if (path.startsWith("/rest/api/3/search/jql")) {
        const jql = new URL(path, "https://jira.test").searchParams.get("jql")!;
        searches.push(jql);
        const ids = jql.includes("updated >=") ? changed : issues;
        return Response.json({
          issues: ids.map((id) => ({ id })),
          isLast: !(jql.includes("updated >=") && moreChanges),
          ...(jql.includes("updated >=") && moreChanges && { nextPageToken: "next" }),
        });
      }
      const match = path.match(/^\/rest\/api\/3\/issue\/(100\d)\?/);
      if (match)
        return Response.json({
          id: match[1],
          key: `PAY-${match[1]}`,
          fields: {
            project: { id: "99" },
            summary: `Issue ${match[1]}`,
            description: adf("Test"),
            updated: "2026-11-24T12:00:00.000Z",
          },
        });
      return jira(path, request);
    });
    fixture.appContext.mockReturnValue({
      installation: { contexts: ["ari:cloud:jira::site/test"] },
    });
    const storage = vi.spyOn(workspaceStore, "workspacePayloadBytes");
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-11-30T12:00:00.000Z"));
      await send("enableTracking");
      expect(searches.pop()).not.toContain("updated");
      // Four new versions in one step measure storage once.
      expect(storage).toHaveBeenCalledTimes(1);
      expect((await send("checkpointHistory")).checkpoints).toHaveLength(4);

      // An idle hour: one changes query, no per-task reads.
      vi.setSystemTime(new Date("2026-11-30T13:00:00.000Z"));
      let requests = fixture.sqlRequests;
      await reconcileAllTracking();
      expect(searches.pop()).toMatch(/^project = 99 AND updated >= -75m /);
      expect(fixture.sqlRequests - requests).toBeLessThanOrEqual(3);
      expect(await send("trackingStatus")).toMatchObject({
        lastSuccessfulSync: "2026-11-30T13:00:00.000Z",
        lastSyncCounts: { issues: 4, pages: 0, additional: 0 },
      });

      // A changed task is captured by the next hourly check.
      changed = ["1002"];
      vi.setSystemTime(new Date("2026-11-30T14:00:00.000Z"));
      await reconcileAllTracking();
      expect(searches.pop()).toContain("updated >= -75m");
      expect(await send("trackingStatus")).toMatchObject({
        lastSyncCounts: { issues: 4, pages: 0, additional: 0 },
      });

      // Too many changes for one page fall back to a complete scan.
      moreChanges = true;
      vi.setSystemTime(new Date("2026-11-30T15:00:00.000Z"));
      await reconcileAllTracking();
      expect(searches.slice(-2)).toEqual([
        expect.stringContaining("updated >="),
        "project = 99 ORDER BY key ASC",
      ]);
      expect(await send("trackingStatus")).toMatchObject({
        lastSuccessfulSync: "2026-11-30T15:00:00.000Z",
        lastSyncCounts: { issues: 4, pages: 0, additional: 0 },
      });
      moreChanges = false;

      // A day after the last complete scan, every source is read again.
      vi.setSystemTime(new Date("2026-12-01T15:00:00.000Z"));
      await reconcileAllTracking();
      expect(searches.pop()).toBe("project = 99 ORDER BY key ASC");

      // A manual check always reads every source.
      vi.setSystemTime(new Date("2026-12-01T15:10:00.000Z"));
      await send("retryTracking");
      expect(searches.pop()).toBe("project = 99 ORDER BY key ASC");
    } finally {
      storage.mockRestore();
      vi.useRealTimers();
    }
  });

  it("backs off errors without delaying a manual retry or the next unfinished phase", async () => {
    const jira = fixture.jira.getMockImplementation()!;
    fixture.jira.mockImplementation(async (path, request) => {
      if (path.startsWith("/rest/api/3/search/jql"))
        return Response.json({ issues: [{ id: "101" }], isLast: true });
      if (path === "/rest/api/3/project/99") return Response.json({ key: "PAY" });
      return jira(path, request);
    });
    fixture.confluence.mockResolvedValue(new Response(null, { status: 403 }));
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-11-30T12:00:00.000Z"));
      await send("enableTracking");
      await reconcileAllTracking();
      expect(await send("trackingStatus")).toMatchObject({
        phase: "pages",
        syncFailure: { message: expect.stringContaining("Restore its access") },
      });

      vi.setSystemTime(new Date("2026-11-30T12:05:00.000Z"));
      fixture.confluence.mockClear();
      const requests = fixture.sqlRequests;
      await reconcileAllTracking();
      expect(fixture.sqlRequests - requests).toBe(1);
      expect(fixture.confluence).not.toHaveBeenCalled();

      fixture.confluence.mockImplementation(async () => Response.json({ results: [] }));
      await send("retryTracking");
      expect(await send("trackingStatus")).toMatchObject({ phase: "linked" });
      await reconcileAllTracking();
      expect(await send("trackingStatus")).toMatchObject({
        lastSuccessfulSync: "2026-11-30T12:05:00.000Z",
      });
      expect((await send("trackingStatus")).syncFailure).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });
  it("deduplicates retried source versions and preserves older captures for branches", async () => {
    const actor = await authorizeProject("99", "reviewer");
    const first = await captureAutomaticSource(actor, page);
    expect(first.created).toBe(true);
    expect(await captureAutomaticSource(actor, page)).toEqual({
      id: first.id,
      created: false,
    });
    pageVersion = 2;
    pageBody = adf("Updated checkout plan.");
    const second = await captureAutomaticSource(actor, page);
    expect(second.id).not.toBe(first.id);
    const history = await send("checkpointHistory");
    expect(history.checkpoints.map((item: { id: string }) => item.id)).toEqual(
      expect.arrayContaining([first.id, second.id]),
    );
    const branchId = crypto.randomUUID();
    await send("createBranch", {
      requestId: branchId,
      checkpointId: first.id,
      name: "Earlier plan",
    });
    expect((await send("branch", { branchId })).base.id).toBe(first.id);
    allowedPage = false;
    expect(
      (await send("coverage", { checkpointId: first.id })).unavailable,
    ).toBe(1);
  });
  it("pins readable Jira and Confluence observations at the chosen time without copying bodies", async () => {
    const actor = await authorizeProject("99", "reviewer");
    await captureAutomaticSource(actor, { kind: "jira", id: "101" });
    const old = await captureAutomaticSource(actor, page);
    const initial = await send("openProjectState", { captureId: old.id });
    expect(initial.sourceCount).toBe(2);
    expect(initial).not.toHaveProperty("sourceCheckpoints");
    await expect(
      send("openProjectState", { captureId: old.id }, "reviewer", "98"),
    ).rejects.toThrow(/unavailable/);

    pageVersion++;
    pageBody = adf("Guest checkout is now allowed.");
    const fresh = await captureAutomaticSource(actor, page);
    const currentState = await send("openProjectState", {
      captureId: fresh.id,
    });
    expect(await send("openProjectState", { captureId: old.id })).toEqual(
      initial,
    );
    expect(
      fixture
        .db!.prepare(
          "SELECT COUNT(*) AS total FROM kinlet_workspace WHERE kind = 'observation'",
        )
        .get(),
    ).toMatchObject({ total: 3 });
    expect(
      (
        await send("compareProjectStates", {
          baseId: initial.id,
          targetId: currentState.id,
        })
      ).sources,
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ source: ticket, status: "same" }),
        expect.objectContaining({ source: page, status: "changed" }),
      ]),
    );

    const branchId = crypto.randomUUID();
    await send("createBranch", {
      checkpointId: initial.id,
      requestId: branchId,
      name: "Earlier context",
    });
    const runId = crypto.randomUUID();
    await send("openRun", {
      branchId,
      requestId: runId,
      expectedRevision: 0,
      objective: "Review checkout",
    });
    const args = { projectId: "99", runId };
    const principal = { principal: { accountId: "reviewer" } };
    expect(
      JSON.parse(
        await toolReadContext(
          { ...args, sourceKind: "confluence", sourceId: page.id },
          principal,
        ),
      ),
    ).toMatchObject({ body: "Checkout plan text.", version: "1" });
    const loadAgents = async () => (await send("load", { includeAgentTasks: true })).agents;
    expect(await loadAgents()).toEqual([]);
    await toolReadContext({ ...args, agentName: " <b>Codex</b>\n" }, principal);
    await toolReadContext({ ...args, agentName: "bCodexb" }, principal);
    const lastUsedAt = expect.any(String);
    expect(await loadAgents()).toEqual([{ name: "bCodexb", lastUsedAt }]);
    const { payload: savedRun } = fixture.db!
      .prepare("SELECT payload FROM kinlet_workspace WHERE kind = 'run' AND id = ?")
      .get(runId) as { payload: string };
    expect(JSON.parse(savedRun)).toMatchObject({ agentName: "bCodexb", objective: "Review checkout" });
    // Someone else's request isn't readable, so it doesn't count as activity.
    await toolReadContext(
      { ...args, runId: crypto.randomUUID(), agentName: "Stranger" },
      principal,
    );
    expect(await loadAgents()).toHaveLength(1);
    expect(await send("load", {})).not.toHaveProperty("agents");
    allowedPage = false;
    expect(JSON.parse(await toolReadContext(args, principal))).toMatchObject({
      sources: [expect.objectContaining({ source: ticket })],
      run: { sources: [ticket] },
      unavailable: 1,
    });
    expect(
      await send("compareProjectStates", {
        baseId: initial.id,
        targetId: currentState.id,
      }),
    ).toMatchObject({ unavailable: 1 });
  });

  it("pages project checkpoint history without skipping captures with the same timestamp", async () => {
    const ids = Array.from({ length: 31 }, () => crypto.randomUUID());
    const timestamp = "2026-11-24T12:00:00.000Z";
    const statement = fixture.db!.prepare(
      "INSERT INTO kinlet_workspace VALUES (?, ?, ?, ?, ?, ?, ?)",
    );
    for (const id of ids)
      statement.run(
        "99",
        "checkpoint",
        id,
        "",
        1,
        timestamp,
        JSON.stringify({
          id,
          name: "Saved state",
          startedAt: timestamp,
          finishedAt: timestamp,
          author: "reviewer",
          sources: [],
        }),
      );
    const foreign = crypto.randomUUID();
    statement.run(
      "98",
      "checkpoint",
      foreign,
      "",
      1,
      timestamp,
      JSON.stringify({
        id: foreign,
        name: "Other project",
        startedAt: timestamp,
        author: "reviewer",
        sources: [],
      }),
    );
    const first = await send("checkpointHistory");
    expect(first.checkpoints).toHaveLength(25);
    expect(first.next).toBeTruthy();
    const second = await send("checkpointHistory", { cursor: first.next });
    expect(second.checkpoints).toHaveLength(6);
    expect(second.next).toBeNull();
    const found = [...first.checkpoints, ...second.checkpoints].map(
      (entry: { id: string }) => entry.id,
    );
    expect(new Set(found)).toEqual(new Set(ids));
    expect(found).not.toContain(foreign);
    await expect(
      send("checkpointSummary", { checkpointId: foreign }),
    ).rejects.toThrow("unavailable");
    await expect(
      send("checkpointHistory", { cursor: { at: "bad", id: ids[0] } }),
    ).rejects.toMatchObject({
      failure: { reference: expect.stringMatching(/^KINLET-[A-F0-9]{8}$/) },
    });
  });
  it("suggests accessible same-site Confluence pages linked from Jira issues", async () => {
    const jira = fixture.jira.getMockImplementation()!;
    const confluence = fixture.confluence.getMockImplementation()!;
    fixture.jira.mockImplementation(
      async (path: string, request?: RequestInit) => {
        if (path === "/rest/api/3/project/99")
          return Response.json({
            id: "99",
            key: "PAY",
            self: "https://example.atlassian.net/rest/api/3/project/99",
          });
        if (path.startsWith("/rest/api/3/search/jql?"))
          return Response.json({
            isLast: true,
            issues: [
              { id: "101", key: "PAY-1", fields: { summary: "Checkout" } },
            ],
          });
        if (path === "/rest/api/3/issue/PAY-1/remotelink")
          return Response.json([
            {
              object: {
                url: "https://example.atlassian.net/wiki/spaces/OTHER/pages/201/Plan",
              },
            },
            {
              object: {
                url: "https://other.atlassian.net/wiki/spaces/OTHER/pages/202/Private",
              },
            },
          ]);
        return jira(path, request);
      },
    );
    fixture.confluence.mockImplementation(
      async (path: string, request?: RequestInit) => {
        if (path.startsWith("/wiki/api/v2/spaces?"))
          return Response.json({ results: [] });
        return confluence(path, request);
      },
    );
    expect((await send("discover")).pages).toEqual([
      { id: "201", title: "Checkout plan" },
    ]);
    allowedPage = false;
    expect((await send("discover")).pages).toEqual([]);
  });

  it("discovers the current project's visible tasks and matching-space pages without saving them", async () => {
    const jira = fixture.jira.getMockImplementation()!;
    fixture.jira.mockImplementation(
      async (path: string, request?: RequestInit) => {
        if (path === "/rest/api/3/project/99")
          return Response.json({ id: "99", key: "PAY" });
        if (path.startsWith("/rest/api/3/search/jql?"))
          return Response.json({
            isLast: true,
            issues: [
              { id: "101", key: "PAY-1", fields: { summary: "Checkout" } },
            ],
          });
        return jira(path, request);
      },
    );
    fixture.confluence.mockImplementation(async (path: string) => {
      if (path.startsWith("/wiki/api/v2/spaces?"))
        return Response.json({
          results: [{ id: "123", key: "PAY", homepageId: "200" }],
        });
      if (path.startsWith("/wiki/api/v2/spaces/123/pages?"))
        return Response.json({
          results: [
            { id: "200", title: "Home" },
            { id: "201", title: "Checkout plan" },
          ],
        });
      return new Response(null, { status: 403 });
    });
    expect(await send("discover")).toMatchObject({
      issues: [{ id: "101", key: "PAY-1", title: "Checkout" }],
      pages: [{ id: "201", title: "Checkout plan" }],
      pageError: "",
      issuesTruncated: false,
      pagesTruncated: false,
    });
    expect((await send("load")).scope).toBeNull();
  });

  it("reports truncated discovery and Confluence access failures without changing the scope", async () => {
    const jira = fixture.jira.getMockImplementation()!;
    fixture.jira.mockImplementation(
      async (path: string, request?: RequestInit) => {
        if (path === "/rest/api/3/project/99")
          return Response.json({ id: "99", key: "PAY" });
        if (path.startsWith("/rest/api/3/search/jql?"))
          return Response.json({
            nextPageToken: "next-page",
            issues: Array.from({ length: 21 }, (_, i) => ({
              id: String(i + 100),
              key: `PAY-${i + 1}`,
              fields: { summary: `Task ${i + 1}` },
            })),
          });
        return jira(path, request);
      },
    );
    fixture.confluence.mockResolvedValue(new Response(null, { status: 403 }));
    const found = await send<{
      issues: unknown[];
      pages: unknown[];
      issuesTruncated: boolean;
      pageError: string;
    }>("discover");
    expect(found.issues).toHaveLength(20);
    expect(found.issuesTruncated).toBe(true);
    expect(found.pages).toEqual([]);
    expect(found.pageError).toContain("unavailable");
    expect((await send("load")).scope).toBeNull();
  });

  it.each(["jira", "confluence"] as const)(
    "resumes a %s policy demo after consent and an uncertain create and publishes one change per reviewed checkout field",
    async (mode) => {
      const native = new Map<
        string,
        {
          summary: string;
          description: ReturnType<typeof adf>;
          labels: string[];
        }
      >();
      let loseCreateResponse = true;
      let canCreateSample = false;
      let canChangePolicy = false;
      const consent = Object.assign(new Error("Authentication Required"), {
        name: "NEEDS_AUTHENTICATION_ERR",
        status: 401,
      });
      const jira = fixture.jira.getMockImplementation()!;
      fixture.jira.mockImplementation(
        async (path: string, request?: RequestInit) => {
          if (path.includes("/createmeta/"))
            return Response.json({
              issueTypes: [{ id: "10001", name: "Task", subtask: false }],
            });
          if (path === "/rest/api/3/issue" && request?.method === "POST") {
            if (!canCreateSample) throw consent;
            const fields = JSON.parse(String(request.body)).fields;
            const id = String(301 + native.size);
            native.set(id, fields);
            if (loseCreateResponse) {
              loseCreateResponse = false;
              return new Response(null, { status: 503 });
            }
            return Response.json({ id }, { status: 201 });
          }
          if (path === "/rest/api/3/search/jql") {
            const { jql } = JSON.parse(String(request?.body));
            return Response.json({
              issues: [...native].flatMap(([id, fields]) =>
                fields.labels.some((label) => jql.includes(label))
                  ? [{ id, fields }]
                  : [],
              ),
            });
          }
          const id = path.match(/^\/rest\/api\/3\/issue\/(30[12])/u)?.[1];
          const fields = id && native.get(id);
          if (id && fields) {
            if (request?.method === "PUT") {
              if (id === "302" && !canChangePolicy) throw consent;
              writes.push(id);
              Object.assign(fields, JSON.parse(String(request.body)).fields);
              return new Response(null, { status: 204 });
            }
            return Response.json({
              id,
              key: "PAY-" + id,
              fields: {
                ...fields,
                project: { id: "99" },
                updated: "2026-11-21T12:00:00Z",
              },
            });
          }
          return jira(path, request);
        },
      );
      let policyPage: { title: string; body: { value: string } } | undefined;
      let policyVersion = 1;
      const confluence = fixture.confluence.getMockImplementation()!;
      fixture.confluence.mockImplementation(
        async (path: string, request?: RequestInit) => {
          if (path.startsWith(current)) {
            const existing = await confluence(path, request);
            return Response.json({ ...(await existing.json()), spaceId: "40" });
          }
          if (path === "/wiki/api/v2/pages" && request?.method === "POST") {
            const payload = JSON.parse(String(request.body));
            expect(payload.spaceId).toBe("40");
            expect(payload.title).not.toBe(pageTitle);
            expect(policyPage).toBeUndefined();
            policyPage = payload;
            return Response.json({ id: "401" }, { status: 201 });
          }
          if (path.startsWith("/wiki/api/v2/pages/401") && policyPage) {
            if (request?.method === "PUT") {
              if (!canChangePolicy) throw consent;
              const payload = JSON.parse(String(request.body));
              expect(payload.version.number).toBe(policyVersion + 1);
              policyPage = payload;
              policyVersion++;
              writes.push("Confluence");
              return new Response(null, { status: 200 });
            }
            return Response.json({
              id: "401",
              status: "current",
              title: policyPage.title,
              version: { number: policyVersion },
              body: { atlas_doc_format: policyPage.body },
            });
          }
          return confluence(path, request);
        },
      );
      const requestId = crypto.randomUUID();
      const setup = {
        requestId,
        confirmed: true,
        pageId: mode === "confluence" ? "201" : undefined,
      };
      await expect(send("setupCheckoutDemo", setup)).rejects.toBe(consent);
      expect(native.size).toBe(0);
      canCreateSample = true;
      await expect(send("setupCheckoutDemo", setup)).rejects.toThrow(
        /Continue setup/,
      );
      expect(native.size).toBe(1);
      const demo = await send("setupCheckoutDemo", setup);
      expect(await send("setupCheckoutDemo", setup)).toEqual(demo);
      expect(native.size).toBe(mode === "jira" ? 2 : 1);
      expect(native.get("301")).toMatchObject({
        summary: "Checkout test (Kinlet practice)",
      });
      if (mode === "jira") {
        const rules = native.get("302")!;
        expect(rules.summary).toBe("Checkout rules (Kinlet practice)");
        // A practice started with the original, longer title can still finish.
        rules.summary = `Kinlet demo ${requestId} · Checkout policy`;
      } else {
        expect(policyPage?.title).toBe(
          `Checkout rules (Kinlet practice ${requestId.slice(0, 8)})`,
        );
      }
      await expect(
        send("changeCheckoutDemoPolicy", { requestId }),
      ).rejects.toBe(consent);
      expect(writes).toEqual([]);
      canChangePolicy = true;
      await send("changeCheckoutDemoPolicy", { requestId });
      await send("changeCheckoutDemoPolicy", { requestId });
      const original = await send("previewProposal", {
        proposalId: demo.proposalId,
      });
      expect(original.choices).toMatchObject([
        { field: "title", hold: "evidence_changed" },
        { field: "body", available: true },
      ]);
      async function publish(proposalId: string, selection: unknown[]) {
        const publicationId = crypto.randomUUID();
        await send("approve", {
          proposalId,
          requestId: publicationId,
          selection,
          reason: "Verified current sample policy.",
        });
        expect((await send("publishNext", { publicationId })).status).toBe(
          "applied",
        );
        await send("publishNext", { publicationId });
      }
      await publish(demo.proposalId, [original.choices[1]]);
      const repair = await send("prepareCheckoutDemoRepair", { requestId });
      expect(await send("prepareCheckoutDemoRepair", { requestId })).toEqual(
        repair,
      );
      const revised = await send("previewProposal", { proposalId: repair.id });
      expect(revised.choices).toMatchObject([
        { field: "title", available: true },
      ]);
      await publish(repair.id, revised.choices);
      expect(await send("checkoutDemoStatus", { requestId })).toMatchObject({
        repaired: true,
        retryApplied: true,
        policyChanged: true,
      });
      expect(writes).toEqual([
        mode === "jira" ? "302" : "Confluence",
        "301",
        "301",
      ]);
    },
  );

  it("exposes a new exception for comparison when the exact quote still matches", async () => {
    pageBody = adf("Retry the same order.");
    const { checkpointId, branchId } = await savedBranch();
    await send("saveDraft", {
      branchId,
      expectedRevision: 0,
      requestId: crypto.randomUUID(),
      change: {
        source: ticket,
        title: "Always reuse the original order",
        citations: {
          title: [
            { source: page, quote: "Retry the same order.", required: true },
          ],
        },
      },
    });
    const proposalId = crypto.randomUUID();
    await send("submitProposal", {
      branchId,
      expectedRevision: 1,
      requestId: proposalId,
      name: "Checkout payment retries",
    });
    pageVersion++;
    pageBody = adf(
      "Retry the same order. Exception: retrying a payment during a dispute must create a new order.",
    );

    const result = await send("previewProposal", { proposalId });
    expect(result.choices).toMatchObject([
      {
        field: "title",
        available: true,
        citations: [
          {
            status: "current",
            quote: "Retry the same order.",
            savedVersion: "1",
            version: "2",
          },
        ],
      },
    ]);
    expect(
      await send("compare", { baseId: checkpointId, source: page }),
    ).toMatchObject({
      saved: {
        status: "captured",
        version: { version: "1", body: adf("Retry the same order.") },
      },
      current: { status: "captured", version: { version: "2", body: pageBody } },
    });
    expect(writes).toEqual([]);
  });

  it("finds verified approvals that cite a changed page and opens one follow-up", async () => {
    pageBody = adf("Retry the same order.");
    const { checkpointId, branchId } = await savedBranch();
    await send("saveDraft", {
      branchId, expectedRevision: 0, requestId: crypto.randomUUID(),
      change: {
        source: ticket, title: "Check the payment retry", body: "Retry the same order.",
        citations: { body: [{ source: page, quote: "Retry the same order.", required: true }] },
      },
    });
    const proposalId = crypto.randomUUID();
    await send("submitProposal", {
      branchId, expectedRevision: 1, requestId: proposalId, name: "Payment retry checks",
    });
    pageBody = adf("Store policy. Retry the same order.");
    pageVersion++;
    const { choices } = await send("previewProposal", { proposalId });
    const { id: publicationId } = await send("approve", {
      proposalId, requestId: crypto.randomUUID(), selection: choices, reason: "Both checks are useful.",
    });
    const recheck = { checkpointId, source: page };
    expect((await send("recheckDecisions", recheck)).hits).toEqual([]);
    await send("publishNext", { publicationId });
    await send("publishNext", { publicationId });
    expect((await send("recheckDecisions", recheck)).hits).toEqual([]);

    pageBody = adf("Retry the same order. Exception: disputes use a new order.");
    pageVersion++;
    const results = await send("recheckDecisions", recheck);
    expect(results).toMatchObject({
      hits: [{
        publicationId, baseId: checkpointId, field: "body", taskKey: "PAY-1", approver: "you",
        evidence: [{ status: "current", savedVersion: "1", version: "3" }],
      }],
      next: null,
    });
    expect(results.hits).toHaveLength(1);
    const follow = { ...recheck, publicationId, step: results.hits[0].step, requestId: crypto.randomUUID() };
    const branch = await send("followUpRecheck", follow);
    expect(await send("followUpRecheck", follow)).toEqual(branch);
    expect(await send("branch", { branchId: branch.id })).toMatchObject({ changes: [] });
    expect(writes).toEqual(["Jira", "Jira"]);

    pageBody = adf("Retries use a new order.");
    pageVersion++;
    expect((await send("recheckDecisions", recheck)).hits[0].evidence).toMatchObject([
      { status: "changed" },
    ]);
    allowedPage = false;
    expect(await send("recheckDecisions", recheck)).toEqual({
      hits: [], next: null, sourceUnavailable: true,
    });
    await expect(send("followUpRecheck", follow)).rejects.toThrow(/unavailable/);
  });

  it("prepares stable Codex context from a Jira task and its readable linked requirements", async () => {
    const jira = fixture.jira.getMockImplementation()!;
    fixture.jira.mockImplementation(async (path, request) => {
      if (path === sourceIssue + "/remotelink")
        return Response.json([
          { object: { url: "https://kinlet-test.atlassian.net/wiki/spaces/PAY/pages/201/Policy" } },
          { object: { url: "https://kinlet-test.atlassian.net/wiki/spaces/PAY/pages/202/Restricted" } },
          { object: { url: "https://other.atlassian.net/wiki/spaces/PAY/pages/203/Unrelated" } },
        ]);
      const response = await jira(path, request);
      if (!path.startsWith(sourceIssue + "?") || !response.ok) return response;
      return Response.json({
        ...(await response.json()),
        self: "https://kinlet-test.atlassian.net/rest/api/3/issue/101",
      });
    });
    const context = await send("taskReviewContext", { issueId: ticket.id });
    expect(context).toMatchObject({
      task: { key: "PAY-1" },
      pages: [{ id: "201", version: "1" }],
      suggestionsIncomplete: true,
    });
    const prepare = {
      issueId: ticket.id, version: context.task.version, pages: [{ id: "201", version: "1" }],
      objective: "Check the payment retry", requestId: crypto.randomUUID(),
    };
    await expect(send("prepareTaskReview", { ...prepare, pages: [{ id: "203", version: "1" }] }))
      .rejects.toThrow(/links changed/);
    await expect(send("taskReviewContext", { issueId: ticket.id }, "reviewer", "98"))
      .rejects.toThrow("Choose a task in this Jira project.");
    const first = await send("prepareTaskReview", prepare);
    pageVersion++;
    expect(await send("prepareTaskReview", prepare)).toEqual(first);
    await expect(send("prepareTaskReview", { ...prepare, requestId: crypto.randomUUID() }))
      .rejects.toThrow(/requirement changed/);
    const saved = await send("context", { runId: first.id, source: page });
    expect(saved).toMatchObject({ status: "captured", version: "1" });
    allowedPage = false;
    await expect(send("prepareTaskReview", prepare)).rejects.toThrow(/no longer available/);
    const taskOnly = await send("prepareTaskReview", { ...prepare, pages: [], requestId: crypto.randomUUID() });
    expect(await send("context", { runId: taskOnly.id })).toMatchObject({
      sources: [{ source: ticket }],
    });
    expect(writes).toEqual([]);
  });

  it("records held edits at approval and links the repair receipt after verification", async () => {
    pageBody = adf("Sign-in is required. Retry the same order.");
    const { branchId } = await savedBranch();
    await send("saveDraft", {
      branchId,
      expectedRevision: 0,
      requestId: crypto.randomUUID(),
      change: {
        source: ticket,
        title: "Require sign-in",
        body: "Retry the same order.",
        citations: {
          title: [
            { source: page, quote: "Sign-in is required.", required: true },
          ],
          body: [
            { source: page, quote: "Retry the same order.", required: true },
          ],
        },
      },
    });
    const { id: runId } = await send("openRun", {
      branchId,
      expectedRevision: 1,
      requestId: crypto.randomUUID(),
      objective: "Review the checkout requirements",
    });
    await toolReadContext(
      { projectId: "99", runId, agentName: "Codex" },
      { principal: { accountId: "reviewer" } },
    );
    const proposalId = crypto.randomUUID();
    await submitWorkspaceProposal(await authorizeProject("99", "reviewer"), {
      branchId,
      expectedRevision: 1,
      requestId: proposalId,
      name: "Checkout acceptance",
    }, runId);
    pageVersion++;
    pageBody = adf("Sign-in is optional. Retry the same order.");
    const { choices } = await send("previewProposal", { proposalId });
    const { id: publicationId } = await send("approve", {
      proposalId,
      requestId: crypto.randomUUID(),
      selection: choices.filter(
        ({ available }: { available: boolean }) => available,
      ),
      reason: "Keep the payment retry test.",
    });
    expect(await send("publication", { publicationId })).toMatchObject({
      heldAtApproval: 1,
      otherEdits: 1,
      steps: [{
        field: "body",
        status: "pending",
        approvedChanges: [{ field: "body", value: "Retry the same order." }],
      }],
    });

    pageVersion++;
    pageBody = adf("Sign-in is required. Retry the same order.");
    expect(await send("publishNext", { publicationId })).toMatchObject({
      done: true,
      status: "applied",
    });
    expect(await send("publication", { publicationId })).toMatchObject({
      heldAtApproval: 1,
      steps: [{ field: "body", status: "applied" }],
    });
    expect(
      (await send("previewProposal", { proposalId })).choices,
    ).toMatchObject([{ field: "title", available: true }]);
    expect(jiraTitle).toBe("Checkout");
    expect(writes).toEqual(["Jira"]);

    pageVersion++;
    pageBody = adf("Sign-in is optional. Retry the same order.");
    async function prepareRepair(parent: string, quote: string, title: string) {
      const parentReview = await send("previewProposal", { proposalId: parent });
      expect(parentReview.choices).toMatchObject([
        { field: "title", hold: "evidence_changed" },
      ]);
      const branch = await send("repair", {
        proposalId: parent,
        fieldId: parentReview.choices[0].id,
      });
      await send("saveDraft", {
        branchId: branch.id,
        expectedRevision: 1,
        requestId: crypto.randomUUID(),
        change: {
          source: ticket,
          title,
          citations: { title: [{ source: page, quote, required: true }] },
        },
      });
      const repairProposalId = crypto.randomUUID();
      await send("submitProposal", {
        branchId: branch.id,
        expectedRevision: 2,
        requestId: repairProposalId,
        name: title,
      });
      const review = await send("previewProposal", {
        proposalId: repairProposalId,
      });
      const receipt = await send("approve", {
        proposalId: repairProposalId,
        requestId: crypto.randomUUID(),
        selection: review.choices,
        reason: "Use the revised checkout requirement.",
      });
      return { proposalId: repairProposalId, publicationId: receipt.id };
    }

    const first = await prepareRepair(
      proposalId,
      "Sign-in is optional.",
      "Verify guest checkout",
    );
    const summaryReads = fixture.sqlRequests;
    expect(await send("load")).toMatchObject({
      proposals: expect.arrayContaining([expect.objectContaining({ id: proposalId, runId, done: false })]),
    });
    // Scope, five record lists, and branch revision heads. No counter query.
    expect(fixture.sqlRequests - summaryReads).toBe(7);
    const pending = await send("previewProposal", { proposalId });
    expect(pending).toMatchObject({ agentProposal: true, agentName: "Codex" });
    expect(pending.choices).toMatchObject([
      { field: "title", hold: "evidence_changed" },
    ]);
    expect(pending).not.toHaveProperty("repairs");
    // One edit is in Jira, one is on hold, and its approved fix isn't published yet.
    expect(await send("attention")).toMatchObject({
      edits: { published: 1, waiting: 1, held: 1, leftOut: 0, recentOnly: false },
      changedRules: [{
        source: page, before: "Sign-in is required.", after: "Sign-in is optional.",
        held: 1, proposalIds: [proposalId],
      }],
    });
    pageVersion++;
    pageBody = adf("Guest payment retries are allowed. Retry the same order.");
    expect(
      await send("publishNext", { publicationId: first.publicationId }),
    ).toMatchObject({ status: "source_changed" });

    const second = await prepareRepair(
      first.proposalId,
      "Guest payment retries are allowed.",
      "Verify guest payment retries",
    );
    const { publicationId: repairReceiptId } = second;
    expect(
      await send("publishNext", { publicationId: repairReceiptId }),
    ).toMatchObject({ status: "applied" });
    expect(
      await send("previewProposal", { proposalId: first.proposalId }),
    ).toMatchObject({
      choices: [],
      repairs: [{ field: "title", publicationId: repairReceiptId }],
    });
    expect(await send("previewProposal", { proposalId })).toMatchObject({
      choices: [],
      repairs: [
        {
          field: "title",
          source: ticket,
          label: "Verify guest payment retries",
          publicationId: repairReceiptId,
          verifiedAt: expect.any(String),
        },
      ],
    });
    expect(jiraBody).toEqual(adf("Retry the same order."));
    expect(writes).toEqual(["Jira", "Jira"]);
    const finished = await send("attention");
    expect(finished.edits).toMatchObject({ published: 2, held: 0 });
    expect(finished.changedRules).toEqual([]);
    // A published edit doesn't return to the queue when Jira or its requirement changes later.
    const [savedTitle, savedPage] = [jiraTitle, pageBody];
    jiraTitle = "Renamed in Jira";
    pageBody = adf("Retry the same order.");
    expect((await send("previewProposal", { proposalId: second.proposalId })).choices)
      .toMatchObject([{ field: "title", hold: "evidence_changed" }]);
    const later = await send("attention");
    expect(later.edits).toMatchObject({ published: 2, held: 0 });
    for (const proposal of later.proposals) {
      expect(proposal).not.toHaveProperty("held");
      expect(proposal).not.toHaveProperty("conflicts");
    }
    [jiraTitle, pageBody] = [savedTitle, savedPage];
    expect(await send("load")).toMatchObject({
      proposals: expect.arrayContaining([expect.objectContaining({ id: proposalId, runId, done: true })]),
    });

    allowedPage = false;
    // Rules and counts stay hidden from someone who can't open the page.
    expect(await send("attention")).toMatchObject({
      edits: { published: 0, waiting: 0, held: 0, leftOut: 0 },
      changedRules: [],
    });
    const hiddenReceipt = await send("publication", { publicationId });
    expect(hiddenReceipt).not.toHaveProperty("heldAtApproval");
    expect(hiddenReceipt).not.toHaveProperty("otherEdits");
    const restricted = await send("previewProposal", { proposalId });
    expect(restricted).not.toHaveProperty("repairs");
    expect(restricted).not.toHaveProperty("agentName");
    expect(restricted.choices).toMatchObject([
      { field: "title", hold: "evidence_unavailable", proposed: "" },
    ]);
  });

  it("lets the reviewer choose evidence when two sources caused a hold", async () => {
    pageBody = adf("Sign-in is required.");
    const { branchId } = await savedBranch();
    await send("saveDraft", {
      branchId,
      expectedRevision: 0,
      requestId: crypto.randomUUID(),
      change: {
        source: ticket,
        body: "Test checkout with a signed-in shopper.",
        citations: {
          body: [
            { source: ticket, quote: "Checkout", required: true },
            { source: page, quote: "Sign-in is required.", required: true },
          ],
        },
      },
    });
    const proposalId = crypto.randomUUID();
    await send("submitProposal", {
      branchId,
      expectedRevision: 1,
      requestId: proposalId,
      name: "Signed-in checkout test",
    });
    jiraTitle = "Guest checkout";
    pageBody = adf("Sign-in is optional.");
    pageVersion++;
    const { choices } = await send("previewProposal", { proposalId });
    expect(choices[0]).toMatchObject({
      hold: "evidence_changed",
      citations: [{ status: "changed" }, { status: "changed" }],
    });
    const repair = await send("repair", { proposalId, fieldId: choices[0].id });
    expect(
      (await send("branch", { branchId: repair.id })).repairEvidence,
    ).toBeUndefined();
  });

  it("holds the dependent field and safely publishes an independent field of the same Jira ticket", async () => {
    pageBody = adf("Sign-in is required. Retry the same order.");
    const actor = await authorizeProject("99", "reviewer");
    await captureAutomaticSource(actor, { kind: "jira", id: "101" });
    const capture = await captureAutomaticSource(actor, page);
    const state = await send("openProjectState", { captureId: capture.id });
    const branchId = crypto.randomUUID();
    await send("createBranch", {
      checkpointId: state.id,
      requestId: branchId,
      name: "Checkout requirement as recorded",
    });
    await send("saveDraft", {
      branchId,
      expectedRevision: 0,
      requestId: crypto.randomUUID(),
      change: {
        source: ticket,
        title: "Require sign-in",
        body: "Retry the same order.",
        citations: {
          title: [
            { source: page, quote: "Sign-in is required.", required: true },
          ],
          body: [
            { source: page, quote: "Retry the same order.", required: true },
          ],
        },
      },
    });
    const proposalId = crypto.randomUUID();
    await send("submitProposal", {
      branchId,
      expectedRevision: 1,
      requestId: proposalId,
      name: "Checkout acceptance",
      templateId: "requirement",
    });
    pageVersion++;
    pageBody = adf(
      "An unrelated heading. Sign-in is required. Retry the same order.",
    );
    const initial = await send("previewProposal", { proposalId });
    expect(
      initial.choices.every((item: { available: boolean }) => item.available),
    ).toBe(true);
    const publicationId = crypto.randomUUID();
    await send("approve", {
      proposalId,
      requestId: publicationId,
      selection: initial.choices,
      reason: "Use current evidence.",
    });
    pageVersion++;
    pageBody = adf("Sign-in is optional. Retry the same order.");
    const updated = await send("previewProposal", { proposalId });
    expect(updated).toMatchObject({
      branchName: "Checkout requirement as recorded",
      choices: [
        {
          field: "title",
          taskKey: "PAY-1",
          available: false,
          hold: "evidence_changed",
          citations: [{
            quote: "Sign-in is required.",
            currentQuote: "Sign-in is optional.",
            savedVersion: "1",
            version: "3",
          }],
        },
        { field: "body", available: true },
      ],
    });
    expect((await send("attention")).proposals[0].held).toBe(1);
    const [changedVersion, changedBody] = [pageVersion, pageBody];
    const ruleNow = async (text: string) => {
      pageVersion++;
      pageBody = adf(text);
      return (await send("attention")).changedRules[0];
    };
    expect(await ruleNow("An unrelated heading. Retry the same order.")).not.toHaveProperty("removed");
    expect(await ruleNow("Retry the same order.")).toMatchObject({ before: "Sign-in is required.", removed: true });
    [pageVersion, pageBody] = [changedVersion, changedBody];
    await expect(send("publishNext", { publicationId })).resolves.toMatchObject(
      { status: "source_changed" },
    );
    await expect(send("publishNext", { publicationId })).resolves.toMatchObject(
      { status: "applied" },
    );
    expect(writes).toEqual(["Jira"]);
    expect(jiraTitle).toBe("Checkout");
    expect(jiraBody).toEqual(adf("Retry the same order."));
    const fieldId = updated.choices[0].id;
    const repair = await send("repair", { proposalId, fieldId });
    const expectedRepairEvidence = {
      source: page,
      earlierQuotes: [{ quote: "Sign-in is required.", version: "1" }],
      suggestedQuote: "Sign-in is optional.",
    };
    expect(await send("branch", { branchId: repair.id })).toMatchObject({
      repairEvidence: expectedRepairEvidence,
    });
    expect(await send("timeline", { proposalId })).toMatchObject({
      repairDrafts: [{ branchId: repair.id, revisions: [{ revision: 1 }] }],
    });
    pageVersion++;
    pageBody = adf("Sign-in is required. Retry the same order.");
    expect(await send("branch", { branchId: repair.id })).toMatchObject({
      repairEvidence: expectedRepairEvidence,
    });
    pageVersion++;
    pageBody = adf("Sign-in is optional. Retry the same order.");
    expect(await send("repair", { proposalId, fieldId })).toMatchObject({
      id: repair.id,
    });
    await expect(
      send("submitProposal", {
        branchId: repair.id,
        expectedRevision: 1,
        requestId: crypto.randomUUID(),
        name: "Unchanged seed",
      }),
    ).rejects.toThrow(/Save a revised field/);
    const runId = crypto.randomUUID();
    await send("openRun", {
      branchId: repair.id,
      requestId: runId,
      expectedRevision: 1,
      objective: "Revise only the title",
    });
    const tool = { projectId: "99", runId };
    const principal = { principal: { accountId: "reviewer" } };
    expect(JSON.parse(await toolReadContext(tool, principal))).toMatchObject({
      repair: {
        source: ticket,
        field: "title",
        previousDraft: "Require sign-in",
      },
    });
    for (const change of [
      {
        source: ticket,
        title: "Guest checkout",
        body: "Replace the verified check.",
      },
      { source: page, title: "Replace the source page" },
    ]) {
      const attempt = {
        requestId: crypto.randomUUID(),
        expectedRevision: 1,
        change,
      };
      await expect(
        send("saveDraft", { ...attempt, branchId: repair.id }),
      ).rejects.toThrow(/assigned record and field/);
      expect(
        JSON.parse(
          await toolSaveDraft(
            {
              ...tool,
              ...attempt,
              changeJson: JSON.stringify(change),
            },
            principal,
          ),
        ),
      ).toMatchObject({
        error: expect.stringMatching(/assigned record and field/),
      });
    }
    const fork = await send("forkRevision", {
      branchId: repair.id,
      revision: 1,
      requestId: crypto.randomUUID(),
      name: "Repair fork",
    });
    await expect(
      send("saveDraft", {
        branchId: fork.id,
        expectedRevision: 1,
        requestId: crypto.randomUUID(),
        change: { source: ticket, body: "Outside repair scope." },
      }),
    ).rejects.toThrow(/assigned record and field/);
    allowedPage = false;
    expect(
      (await send("branch", { branchId: repair.id })).repairEvidence,
    ).toBeUndefined();
    await expect(send("repair", { proposalId, fieldId })).rejects.toThrow(
      /Restore access/,
    );
    expect(
      JSON.parse(await toolReadContext(tool, principal)).repair,
    ).toBeUndefined();
    allowedPage = true;
    const revised = await toolSaveDraft(
      {
        ...tool,
        expectedRevision: 1,
        requestId: crypto.randomUUID(),
        changeJson: JSON.stringify({
          source: ticket,
          title: "Verify guest checkout",
          citations: {
            title: [
              { source: page, quote: "Sign-in is optional.", required: true },
            ],
          },
        }),
      },
      principal,
    );
    expect(JSON.parse(revised)).toEqual({ revision: 2 });
    await expect(
      send("saveDraft", {
        branchId: repair.id,
        expectedRevision: 1,
        requestId: crypto.randomUUID(),
        change: { source: ticket, title: "Older repair revision" },
      }),
    ).rejects.toThrow(/newer draft revision/);
    const repairProposal = crypto.randomUUID();
    expect(
      JSON.parse(
        await toolSubmitProposal(
          {
            ...tool,
            expectedRevision: 2,
            requestId: repairProposal,
            name: "Repair checkout title",
          },
          principal,
        ),
      ),
    ).toEqual({ id: repairProposal });
    expect(
      (await send("timeline", { proposalId: repairProposal })).entries,
    ).toContainEqual(
      expect.objectContaining({
        title: "Original proposal with held edit",
        id: proposalId,
      }),
    );
    pageVersion++;
    pageBody = adf(
      "Sign-in is required for saved cards. Retry the same order.",
    );
    expect(
      (await send("previewProposal", { proposalId: repairProposal })).choices,
    ).toMatchObject([{ field: "title", hold: "evidence_changed" }]);
    expect(
      (await send("repair", { proposalId: repairProposal, fieldId })).id,
    ).not.toBe(repair.id);
    pageVersion++;
    pageBody = adf("Sign-in is optional. Retry the same order.");
    const successor = await send("followUp", {
      proposalId,
      requestId: crypto.randomUUID(),
      name: "Review sign-in",
      fields: [updated.choices[0].id],
    });
    await expect(
      send("submitProposal", {
        branchId: successor.id,
        expectedRevision: 1,
        requestId: crypto.randomUUID(),
        name: "Retry title",
      }),
    ).rejects.toThrow(/required evidence/);
    await send("saveDraft", {
      branchId: successor.id,
      expectedRevision: 1,
      requestId: crypto.randomUUID(),
      change: {
        source: ticket,
        title: "Allow guest checkout",
        citations: {
          title: [
            { source: page, quote: "Sign-in is optional.", required: true },
          ],
        },
      },
    });
    const successorId = crypto.randomUUID();
    await send("submitProposal", {
      branchId: successor.id,
      expectedRevision: 2,
      requestId: successorId,
      name: "Guest checkout",
    });
    const timeline = await send("timeline", { proposalId: successorId });
    expect(timeline.entries).toContainEqual(
      expect.objectContaining({ title: "Earlier proposal", id: proposalId }),
    );
    const nextPublicationId = crypto.randomUUID();
    const next = await send("previewProposal", { proposalId: successorId });
    await send("approve", {
      proposalId: successorId,
      requestId: nextPublicationId,
      selection: next.choices,
      reason: "Apply the revised requirement.",
    });
    await expect(
      send("publishNext", { publicationId: nextPublicationId }),
    ).resolves.toMatchObject({ status: "applied" });
    const attention = await send("attention");
    expect(
      attention.proposals.find((item: { id: string }) => item.id === proposalId)
        .held,
    ).toBeUndefined();
    expect(
      attention.publications.find(
        (item: { id: string }) => item.id === publicationId,
      ).steps,
    ).toEqual(["applied"]);
    const reversal = await send("reversePublication", {
      publicationId: nextPublicationId,
      requestId: crypto.randomUUID(),
      name: "Restore checkout title",
    });
    const reversalId = crypto.randomUUID();
    await send("submitProposal", {
      branchId: reversal.id,
      expectedRevision: 1,
      requestId: reversalId,
      name: "Restore checkout title",
    });
    expect(
      (await send("previewProposal", { proposalId: reversalId })).choices,
    ).toMatchObject([
      { field: "title", proposed: "Checkout", available: true },
    ]);
    expect(jiraTitle).toBe("Allow guest checkout");
    allowedPage = false;
    expect(
      (await send("previewProposal", { proposalId })).choices[0],
    ).toMatchObject({
      hold: "evidence_unavailable",
      proposed: "",
      citations: [{ status: "unavailable", required: true }],
    });
    expect((await send("publication", { publicationId })).reason).toBe(
      "Review reason unavailable.",
    );
    expect(await send("timeline", { proposalId })).toEqual({
      unavailable: true,
      entries: [],
    });
  });

  it("freezes template permission choices and checks native edit access", async () => {
    const { branchId } = await savedBranch();
    await send("saveTemplate", {
      id: "bug",
      revision: 0,
      name: "Bug fix",
      instructions: "Test both paths.",
      evidenceFor: [],
      approval: "admins",
    });
    const runId = crypto.randomUUID();
    await send("openRun", {
      requestId: runId,
      branchId,
      expectedRevision: 0,
      objective: "Check the bug",
      templateId: "bug",
    });
    await send("saveTemplate", {
      id: "bug",
      revision: 1,
      name: "Bug fix",
      instructions: "Updated instructions.",
      evidenceFor: [],
      approval: "editors",
    });
    expect((await send("context", { runId })).run.template).toMatchObject({
      revision: 1,
      approval: "admins",
    });
    await save(branchId, 0, ticket, "Fix checkout");
    const id = crypto.randomUUID();
    await send("submitProposal", {
      requestId: id,
      branchId,
      expectedRevision: 1,
      name: "Fix checkout",
      templateId: "bug",
    });
    const { choices } = await send("previewProposal", { proposalId: id });
    canEdit = false;
    await expect(
      send("approve", {
        requestId: crypto.randomUUID(),
        proposalId: id,
        selection: choices,
        reason: "Approved",
      }),
    ).rejects.toThrow(/permission to edit/);
    expect(writes).toEqual([]);
  });

  it("carries administrator-confirmed public Bitbucket evidence into new runs", async () => {
    const { branchId } = await savedBranch();
    const evidence = {
      url: "https://bitbucket.org/atlassian/aui/pull-requests/5540",
      commit: "a".repeat(40),
      observedAt: new Date().toISOString(),
      statuses: [{ key: "checks", state: "SUCCESSFUL" }],
    };
    const request = { branchId, evidence, publicConfirmed: true };
    await expect(
      send("importBitbucket", { ...request, publicConfirmed: false }),
    ).rejects.toThrow(/confirm/);
    admin = false;
    await expect(send("importBitbucket", request)).rejects.toThrow(
      /administrator/,
    );
    admin = true;
    await expect(send("importBitbucket", request)).resolves.toEqual(evidence);
    const runId = crypto.randomUUID();
    await send("openRun", {
      branchId,
      requestId: runId,
      expectedRevision: 0,
      objective: "Check build evidence",
    });
    expect((await send("context", { runId })).run.bitbucket).toEqual(evidence);
  });

  it("shows readable linked tickets and rechecks access to a reused decision", async () => {
    expect(await send("crossProjectImpact", { ticket: "PAY-1" })).toEqual([
      expect.objectContaining({ key: "OPS-1", status: "Open" }),
    ]);
    canBrowseOther = false;
    expect(await send("crossProjectImpact", { ticket: "PAY-1" })).toEqual([]);
    canBrowseOther = true;
    const { branchId } = await savedBranch();
    await send("saveDraft", {
      branchId,
      expectedRevision: 0,
      requestId: crypto.randomUUID(),
      change: {
        source: ticket,
        title: "Keep checkout recovery",
        citations: {
          title: [
            { source: page, quote: "Checkout plan text.", required: true },
          ],
        },
      },
    });
    const proposalId = crypto.randomUUID();
    await send("submitProposal", {
      branchId,
      expectedRevision: 1,
      requestId: proposalId,
      name: "Recovery decision",
    });
    const { choices } = await send("previewProposal", { proposalId });
    const publicationId = crypto.randomUUID();
    await send("approve", {
      proposalId,
      requestId: publicationId,
      selection: choices,
      reason: "Keep the existing checkout recovery procedure.",
    });
    await send("publishNext", { publicationId });
    const inOps = (key: string, payload: Record<string, unknown>) =>
      send(key, payload, "reviewer", "98");
    const { hits } = await inOps("searchOtherDecisions", {
      sourceProject: "PAY",
      query: "checkout recovery",
    });
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ publicationId, project: "99" });
    const reused = await inOps("reuseDecision", {
      project: "99",
      publicationId,
      requestId: crypto.randomUUID(),
      ticket: "OPS-1",
      name: "Reuse recovery check",
    });
    expect(await inOps("branchOrigin", { branchId: reused.id })).toMatchObject({
      reason: "Keep the existing checkout recovery procedure.",
      checks: [{ wording: "Keep checkout recovery" }],
    });
    allowedPage = false;
    expect(await inOps("branchOrigin", { branchId: reused.id })).toBeNull();
    expect((await inOps("branch", { branchId: reused.id })).changes).toEqual(
      [],
    );
  });

  it("keeps shared snapshots immutable and hides revoked source content", async () => {
    const { checkpointId } = await savedBranch();
    jiraTitle = "Checkout revised in Jira";
    const second = await send(
      "compare",
      { baseId: checkpointId, source: ticket },
      "teammate",
    );
    expect(second.saved.version.title).toBe("Checkout");
    expect(second.current.version.title).toBe(jiraTitle);
    allowedPage = false;
    const hidden = await send(
      "compare",
      { baseId: checkpointId, source: page },
      "teammate",
    );
    expect(hidden.saved).toEqual({ status: "unavailable" });
    const coverage = await send("coverage", { checkpointId }, "teammate");
    expect(
      coverage.sources.map((item: { source: typeof ticket }) => item.source),
    ).toEqual([ticket]);
    const exported = await send(
      "exportCheckpoint",
      { checkpointId },
      "teammate",
    );
    expect(exported.unavailable).toBe(1);
    expect(
      exported.entries.map(({ source }: { source: typeof ticket }) => source),
    ).toEqual([ticket]);
    expect(JSON.stringify(exported)).not.toContain("Checkout plan text.");
    admin = false;
    await expect(
      send(
        "saveScope",
        { issues: ["PAY-1"], pages: [], revision: 1 },
        "teammate",
      ),
    ).rejects.toThrow(/administrator/);

    allowedPage = true;
    const restored = await send(
      "exportCheckpoint",
      { checkpointId },
      "teammate",
    );
    expect(restored.unavailable).toBe(0);
    expect(restored.entries).toContainEqual(
      expect.objectContaining({ source: page }),
    );
    expect(JSON.stringify(restored)).toContain("Checkout plan text.");
  });

  it("serializes competing drafts, and reads and submits a branch through the authenticated MCP actions", async () => {
    const { branchId } = await savedBranch();
    const writes = await Promise.allSettled([
      save(branchId, 0, ticket, "Alternative A"),
      save(branchId, 0, ticket, "Alternative B"),
    ]);
    expect(writes.filter((item) => item.status === "fulfilled")).toHaveLength(
      1,
    );
    const runId = crypto.randomUUID();
    await send("openRun", {
      requestId: runId,
      branchId,
      expectedRevision: 1,
      objective: "Ship guest checkout",
    });
    const tool = { projectId: "99", runId };
    const principal = { principal: { accountId: "reviewer" } };
    const differentCaller = JSON.parse(
      await toolReadContext(
        { ...tool, context: { accountId: "reviewer" } },
        { principal: { accountId: "teammate" } },
      ),
    );
    expect(differentCaller.error).toMatch(/owned by your Atlassian account/);
    const part = JSON.parse(
      await toolReadContext(
        { ...tool, sourceKind: "jira", sourceId: "101" },
        principal,
      ),
    );
    expect(part.title).toMatch(/^Alternative /);
    const checkpointSource = JSON.parse(
      await toolReadContext(
        {
          ...tool,
          sourceKind: "jira",
          sourceId: "101",
          sourceView: "checkpoint",
        },
        principal,
      ),
    );
    expect(checkpointSource.title).toBe("Checkout");
    const forkId = crypto.randomUUID();
    await send("forkRevision", {
      branchId,
      revision: 1,
      requestId: forkId,
      name: "Reused wording",
    });
    expect((await send("branch", { branchId: forkId })).changes[0].title).toBe(
      part.title,
    );
    const saved = JSON.parse(
      await toolSaveDraft(
        {
          ...tool,
          expectedRevision: "1",
          requestId: crypto.randomUUID(),
          changeJson: JSON.stringify({
            source: page,
            title: "Updated checkout plan",
            citations: {
              title: [
                {
                  source: ticket,
                  quote: checkpointSource.title,
                  required: true,
                },
              ],
            },
          }),
        },
        principal,
      ),
    );
    expect(saved.revision).toBe(2);
    const proposalId = crypto.randomUUID();
    const proposal = JSON.parse(
      await toolSubmitProposal(
        {
          ...tool,
          requestId: proposalId,
          expectedRevision: "2",
          name: "Publish guest checkout wording",
        },
        principal,
      ),
    );
    expect(proposal.id).toBe(proposalId);
    const { choices } = await send(
      "previewProposal",
      { proposalId },
      "teammate",
    );
    expect(choices).toHaveLength(2);
    expect(choices).toContainEqual(
      expect.objectContaining({
        source: page,
        citations: [
          expect.objectContaining({ quote: "Checkout", status: "current" }),
        ],
      }),
    );
  });

  it("rechecks permissions and resumes after an interrupted publication without repeating Jira", async () => {
    const { branchId } = await savedBranch();
    await save(branchId, 0, ticket, "Guest checkout");
    await save(branchId, 1, page, "Guest checkout plan");
    const proposalId = crypto.randomUUID();
    await send("submitProposal", {
      branchId,
      expectedRevision: 2,
      requestId: proposalId,
      name: "Guest checkout",
    });
    const preview = await send("previewProposal", { proposalId });
    const publicationId = crypto.randomUUID();
    const selection = preview.choices.map(
      ({ id, evidence }: { id: string; evidence: string }) => ({
        id,
        evidence,
      }),
    );
    await send("approve", {
      proposalId,
      requestId: publicationId,
      selection,
      reason: "Let guests pay",
    });
    await send("publishNext", { publicationId });
    failPage = true;
    expect(await send("publishNext", { publicationId })).toMatchObject({
      status: "verification_required",
    });
    expect(writes).toEqual(["Jira", "Confluence"]);
    expect(
      (await send("publication", { publicationId })).steps.map(
        (step: { status: string }) => step.status,
      ),
    ).toEqual(["applied", "verification_required"]);
    const interrupted = await send("publication", { publicationId });
    expect(interrupted.steps[0].verifiedChanges).toEqual([
      { field: "title", value: "Guest checkout" },
    ]);
    expect(interrupted.steps[1]).not.toHaveProperty("verifiedChanges");
    expect(interrupted).not.toHaveProperty("otherEdits");
    for (const step of interrupted.steps) expect(step).not.toHaveProperty("approvedChanges");
    fixture.db!.exec(
      "UPDATE kinlet_workspace SET payload = json_set(payload,'$.checkedAt',0) WHERE kind = 'publish-lock'",
    );
    failPage = false;
    // Verify the previous write before retrying the same approved version.
    expect(await send("publishNext", { publicationId })).toMatchObject({
      done: true,
      status: "applied",
    });
    expect(writes).toEqual(["Jira", "Confluence", "Confluence"]);
    const result = await send("capturePublished", { publicationId });
    expect(result.id).toBe(publicationId);
    expect(pageTitle).toBe("Guest checkout plan");
    allowedPage = false;
    const limited = await send("publication", { publicationId });
    expect(limited.steps[1]).not.toHaveProperty("verifiedChanges");
    expect(limited.steps[1]).toMatchObject({ label: "Source unavailable" });
    allowedPage = true;
    expect(
      (await send("searchApprovals", { query: "guests" })).hits[0]
        .publicationId,
    ).toBe(publicationId);
    allowedPage = false;
    expect((await send("searchApprovals", { query: "guests" })).hits).toEqual(
      [],
    );
  });

  it("requires a new approval after a page version advances and keeps the Jira write", async () => {
    const { branchId } = await savedBranch();
    await save(branchId, 0, ticket, "Guest checkout");
    await save(branchId, 1, page, "Guest checkout plan");
    const proposalId = crypto.randomUUID();
    await send("submitProposal", {
      branchId,
      expectedRevision: 2,
      requestId: proposalId,
      name: "Guest checkout",
    });
    const preview = await send("previewProposal", { proposalId });
    const approval = {
      proposalId,
      requestId: crypto.randomUUID(),
      selection: preview.choices,
      reason: "Align the titles",
    };
    await expect(send("approve", approval)).resolves.toEqual({
      id: approval.requestId,
    });
    await expect(send("approve", approval)).resolves.toEqual({
      id: approval.requestId,
    });
    await send("publishNext", { publicationId: approval.requestId });
    pageVersion++;
    await expect(
      send("publishNext", { publicationId: approval.requestId }),
    ).resolves.toMatchObject({ status: "source_changed" });
    expect(writes).toEqual(["Jira"]);
    const remaining = await send("previewProposal", { proposalId });
    expect(remaining.choices).toMatchObject([{ source: page }]);
    const renewed = await send("approve", {
      ...approval,
      requestId: crypto.randomUUID(),
      selection: remaining.choices,
    });
    await expect(
      send("publishNext", { publicationId: renewed.id }),
    ).resolves.toMatchObject({ done: true, status: "applied" });
    expect(writes).toEqual(["Jira", "Confluence"]);
    const attention = await send("attention");
    expect(attention.publications).toContainEqual(
      expect.objectContaining({ id: approval.requestId, steps: ["applied"] }),
    );
    const original = await send("publication", {
      publicationId: approval.requestId,
    });
    expect(
      original.steps.map(({ status }: { status: string }) => status),
    ).toEqual(["applied", "source_changed"]);
  });

  it("protects shared session exports and applies administrator retention", async () => {
    const { branchId } = await savedBranch();
    const runId = crypto.randomUUID();
    await send("openRun", {
      requestId: runId,
      branchId,
      expectedRevision: 0,
      objective: "Review the plan",
    });
    const session = {
      format: "kinlet.codex-session.v1",
      runId,
      threadId: "codex-thread",
      events: [
        {
          kind: "agent_message",
          at: "2026-11-19T12:00:00.000Z",
          text: "Reviewed the draft.",
        },
      ],
    };
    await send("importSession", { runId, session });
    expect((await send("run", { runId }, "teammate")).session.events).toEqual(
      session.events,
    );
    allowedPage = false;
    expect((await send("run", { runId }, "teammate")).session).toBeUndefined();
    allowedPage = true;
    await send("saveRetention", { days: 30 });
    fixture.db!.exec(
      "UPDATE kinlet_workspace SET ordered_at = '2020-01-01T00:00:00Z', payload = json_set(payload,'$.importedAt','2020-01-01T00:00:00Z') WHERE kind = 'session'",
    );
    expect((await send("run", { runId })).session).toBeUndefined();
    expect(await send("retention")).toEqual({ days: 30, hasExpired: true });
    expect(await send("removeExpiredSessions")).toEqual({ count: 1 });
    expect(await send("retention")).toEqual({ days: 30, hasExpired: false });
    admin = false;
    await expect(
      send("saveRetention", { days: 90 }, "teammate"),
    ).rejects.toThrow(/administrator/);
  });

  it("saves two decision branches from one verified set of sources and carries visible findings into Codex", async () => {
    const original = "Require shoppers to sign in before payment.";
    const retry = "Verify that a payment retry uses the original order.";
    const cards = "Require sign-in only for saved cards.";
    const records = [
      {
        id: "102",
        key: "PAY-2",
        title: "Checkout sign-in test",
        text: original,
      },
      { id: "103", key: "PAY-3", title: "Payment retry test", text: retry },
      { id: "104", key: "PAY-4", title: "Saved cards", text: cards },
      {
        id: "105",
        key: "PAY-5",
        title: "Payment recovery",
        text: "Show a recovery screen.",
      },
      { id: "106", key: "HIDDEN-1", title: "Outside project", text: original },
    ];
    let recoveryVisible = true;
    const jira = fixture.jira.getMockImplementation()!;
    fixture.jira.mockImplementation(
      async (path: string, request?: RequestInit) => {
        const record = records.find(({ id }) =>
          path.startsWith("/rest/api/3/issue/" + id + "?"),
        );
        if (record) {
          if (record.key === "PAY-5" && !recoveryVisible)
            return new Response(null, { status: 403 });
          return Response.json({
            id: record.id,
            key: record.key,
            fields: {
              project: { id: record.key === "HIDDEN-1" ? "100" : "99" },
              summary: record.title,
              description: adf(record.text),
              updated: "2026-11-19T12:00:00Z",
            },
          });
        }
        const response = await jira(path, request);
        if (!response.ok || !path.startsWith("/rest/api/3/issue/PAY-1?"))
          return response;
        const issue = await response.json();
        issue.fields.issuelinks = records.map(({ id, key }) => ({
          type: {
            name: "Relates",
            inward: "relates to",
            outward: "relates to",
          },
          outwardIssue: { id, key },
        }));
        return Response.json(issue);
      },
    );
    const confluence = fixture.confluence.getMockImplementation()!;
    let planBody = adf(original + " " + retry);
    fixture.confluence.mockImplementation(
      async (path: string, request?: RequestInit) => {
        const response = await confluence(path, request);
        if (!response.ok || path.endsWith("/operations")) return response;
        if (request?.method === "PUT") {
          planBody = JSON.parse(JSON.parse(String(request.body)).body.value);
          return response;
        }
        const plan = await response.json();
        plan.body.atlas_doc_format.value = JSON.stringify(planBody);
        return Response.json(plan);
      },
    );

    admin = false;
    const target = { anchorKey: "PAY-1", planId: "201" };
    const sources = await send("decisionSources", target);
    expect(sources.tickets.map(({ key }: { key: string }) => key)).toEqual([
      "PAY-2",
      "PAY-3",
      "PAY-4",
      "PAY-5",
    ]);
    expect(sources.omitted).toBe(1);
    const saveComparison = {
      ...target,
      signature: sources.signature,
      requestId: crypto.randomUUID(),
      original,
      first: { name: "Guest checkout", wording: "Allow guests to pay." },
      second: { name: "Saved cards only", wording: cards },
    };
    pageVersion++;
    await expect(send("saveDecisionBranches", saveComparison)).rejects.toThrow(
      /changed/,
    );
    expect((await send("load")).branches).toHaveLength(0);
    saveComparison.signature = (
      await send("decisionSources", target)
    ).signature;
    const [first, second] = await send("saveDecisionBranches", saveComparison);
    expect(first.checkpointId).toBe(second.checkpointId);
    expect(first.id).not.toBe(second.id);
    expect(await send("saveDecisionBranches", saveComparison)).toEqual([
      first,
      second,
    ]);
    expect((await send("load")).branches).toHaveLength(2);
    expect((await send("branch", { branchId: first.id })).changes).toEqual([
      { source: page, body: "Allow guests to pay. " + retry },
    ]);
    expect((await send("branch", { branchId: second.id })).changes).toEqual([
      { source: page, body: cards + " " + retry },
    ]);
    const findings = (await send("branchDecision", { branchId: second.id }))
      .findings;
    expect(findings).toMatchObject([
      { key: "PAY-2", status: "update", quote: original },
      { key: "PAY-3", status: "keep", quote: retry },
      { key: "PAY-4", status: "matches", quote: cards },
      { key: "PAY-5", status: "confirm" },
    ]);
    expect(
      (await send("branchDecision", { branchId: first.id })).findings[2].status,
    ).toBe("confirm");
    const runId = crypto.randomUUID();
    await send("openRun", {
      requestId: runId,
      branchId: second.id,
      expectedRevision: 1,
      objective: "Check the decision follow-ups",
    });
    expect((await send("context", { runId })).decision.findings).toEqual(
      findings,
    );
    recoveryVisible = false;
    const context = await send("context", { runId });
    expect(context.decision.unavailable).toBe(1);
    expect(JSON.stringify(context)).not.toContain("Payment recovery");
    allowedPage = false;
    expect(
      await send("branchDecision", { branchId: second.id }, "teammate"),
    ).toBeNull();
    expect((await send("context", { runId })).decision).toBeUndefined();
    expect(writes).toEqual([]);
    allowedPage = true;
    recoveryVisible = true;
    const proposalId = crypto.randomUUID();
    await send("submitProposal", {
      requestId: proposalId,
      branchId: second.id,
      expectedRevision: 1,
      name: "Use the saved cards option",
    });
    const { choices } = await send("previewProposal", { proposalId });
    expect(choices).toMatchObject([
      { source: page, field: "body", available: true },
    ]);
    const { id: publicationId } = await send("approve", {
      proposalId,
      requestId: crypto.randomUUID(),
      selection: choices,
      reason: "Keep the existing card and retry requirements.",
    });
    await expect(send("publishNext", { publicationId })).resolves.toMatchObject(
      {
        done: true,
        status: "applied",
      },
    );
    expect(writes).toEqual(["Confluence"]);
    await expect(
      send("capturePublished", { publicationId }),
    ).resolves.toMatchObject({
      sourceCount: 6,
    });
  });
});

it("shows the newest saved branch revision in the workspace summary", async () => {
  const account = "reviewer";
  const actor = await authorizeProject("99", account);
  const branchId = "1d83eb46-7c0a-4afe-b756-5cbe55ef213a";
  await actor.store.insert("branch", branchId, {
    id: branchId,
    name: "Checkout review",
    checkpointId: branchId,
    createdAt: "2026-11-26T22:00:00.000Z",
    revision: 0,
  });
  await actor.store.insert(
    "revision",
    branchId + ":1",
    { revision: 1 },
    branchId,
    1,
  );
  await actor.store.insert(
    "revision",
    branchId + ":2",
    { revision: 2 },
    branchId,
    2,
  );
  const other = await authorizeProject("98", account);
  await other.store.insert(
    "revision",
    branchId + ":3",
    { revision: 3 },
    branchId,
    3,
  );
  const workspace = await send("load");
  expect(workspace.branches).toMatchObject([{ id: branchId, revision: 2 }]);
});

it("uses the invoking Forge app ID for the MCP address", async () => {
  expect(await send("load")).not.toHaveProperty("mcpAddress");
  for (const appId of [crypto.randomUUID(), crypto.randomUUID()]) {
    fixture.appContext.mockReturnValue({ appAri: { appId } });
    expect((await send("load")).mcpAddress).toBe("https://mcp.atlassian.com/forge/" + appId);
  }
});

it("includes older branch versions in one project-scoped read when Branches requests them", async () => {
  const actor = await authorizeProject("99", "reviewer");
  const other = await authorizeProject("98", "reviewer");
  const oldVersion = crypto.randomUUID();
  const otherVersion = crypto.randomUUID();
  const at = "2026-10-01T17:00:00.000Z";
  const version = {
    name: "Checkout launch",
    startedAt: at,
    finishedAt: at,
    author: actor.id,
    sources: [ticket],
  };
  await actor.store.insert("checkpoint", oldVersion, { id: oldVersion, ...version });
  await other.store.insert("checkpoint", otherVersion, { id: otherVersion, ...version });
  for (let i = 0; i < 25; i++) {
    const id = crypto.randomUUID();
    await actor.store.insert("checkpoint", id, { id, ...version });
  }
  fixture.db!.prepare("UPDATE kinlet_workspace SET ordered_at = ? WHERE id = ?")
    .run("0001-01-01T00:00:00.000Z", oldVersion);
  for (const checkpointId of [oldVersion, otherVersion]) {
    const id = crypto.randomUUID();
    await actor.store.insert("branch", id, {
      id, name: "Checkout follow-up", checkpointId, createdAt: at, revision: 0,
    });
  }

  const before = fixture.sqlRequests;
  const overview = await send("load");
  const overviewRequests = fixture.sqlRequests - before;
  expect(overview.checkpoints).not.toEqual(expect.arrayContaining([expect.objectContaining({ id: oldVersion })]));

  const branches = await send("load", { includeBranchVersions: true });
  expect(branches.checkpoints).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: oldVersion, finishedAt: at }),
  ]));
  expect(branches.checkpoints).not.toEqual(expect.arrayContaining([expect.objectContaining({ id: otherVersion })]));
  expect(fixture.sqlRequests - before - overviewRequests).toBe(overviewRequests + 1);
});

it("explains misplaced MCP draft fields before saving a revision", async () => {
  const { branchId } = await savedBranch();
  const runId = crypto.randomUUID();
  await send("openRun", {
    branchId, requestId: runId, expectedRevision: 0, objective: "Check guest checkout",
  });
  const principal = { principal: { accountId: "reviewer" } };
  const payload = {
    projectId: "99", runId, requestId: crypto.randomUUID(), expectedRevision: "0",
  };
  const wording = { title: "Verify guest checkout" };

  for (const wrapper of ["fields", "draft"]) {
    const result = await toolSaveDraft({
      ...payload,
      changeJson: JSON.stringify({ source: ticket, [wrapper]: wording }),
    }, principal);
    expect(JSON.parse(result)).toEqual({
      error: "Put title, body and priorityId at the top level of changeJson, not inside a fields object.",
    });
  }
  expect((await send("branch", { branchId })).branch.revision).toBe(0);

  const corrected = await toolSaveDraft({
    ...payload,
    changeJson: JSON.stringify({ source: ticket, ...wording }),
  }, principal);
  expect(JSON.parse(corrected)).toEqual({ revision: 1 });
});

it("uses the latest complete automatic version and withholds restricted agent task text", async () => {
  const { branchId } = await savedBranch();
  const objective = "Recheck the private checkout requirements";
  const runId = crypto.randomUUID();
  await send("openRun", {
    branchId, requestId: runId, expectedRevision: 0, objective,
  });
  const actor = await authorizeProject("99", "reviewer");
  const other = await authorizeProject("98", "reviewer");
  const latestId = crypto.randomUUID();
  const automatic = {
    author: actor.id,
    name: "Automatic Jira capture",
    sources: [ticket],
    startedAt: "2026-11-26T22:00:00.000Z",
    finishedAt: "2026-11-26T22:00:00.000Z",
  };
  await actor.store.insert("checkpoint", latestId, { id: latestId, ...automatic });
  for (const [store, changes] of [
    [actor.store, { startedAt: "2026-11-27T22:00:00.000Z", finishedAt: undefined }],
    [actor.store, { name: "Manual milestone", finishedAt: "2026-11-27T22:00:00.000Z" }],
    [other.store, { finishedAt: "2026-11-27T22:00:00.000Z" }],
  ] as const) {
    const id = crypto.randomUUID();
    await store.insert("checkpoint", id, { id, ...automatic, ...changes });
  }

  const visible = await send("load", { includeAgentTasks: true });
  expect(visible.latestAutomaticVersion).toMatchObject({ id: latestId, automatic: true });
  expect(visible.runs).toMatchObject([{ id: runId, objective }]);

  allowedPage = false;
  const restricted = await send("load", { includeAgentTasks: true });
  expect(restricted.runs[0]).not.toHaveProperty("objective");
  expect((await send("load")).runs[0]).not.toHaveProperty("objective");
});

it("loads older agent-task versions in a single project-scoped query", async () => {
  const actor = await authorizeProject("99", "reviewer");
  const other = await authorizeProject("98", "reviewer");
  const oldIds = [crypto.randomUUID(), crypto.randomUUID()];
  const otherId = crypto.randomUUID();
  const at = "2026-11-26T22:00:00.000Z";
  const version = { name: "Checkout review", author: actor.id, startedAt: at, finishedAt: at, sources: [ticket] };
  for (const id of oldIds) {
    await actor.store.insert("checkpoint", id, { id, ...version });
    fixture.db!.prepare("UPDATE kinlet_workspace SET ordered_at = ? WHERE id = ?")
      .run("2026-01-01T00:00:00.000Z", id);
  }
  await other.store.insert("checkpoint", otherId, { id: otherId, ...version });
  for (let i = 0; i < 25; i++) {
    const id = crypto.randomUUID();
    await actor.store.insert("checkpoint", id, { id, ...version });
  }
  const before = fixture.sqlRequests;
  await send("load", { includeAgentTasks: true });
  const baseline = fixture.sqlRequests - before;

  const expected = [...oldIds, oldIds[0], otherId];
  const tasks = await Promise.all(expected.map(async (checkpointId, index) => {
    const id = crypto.randomUUID();
    const objective = "Review checkout " + index;
    await actor.store.insert("run", id, { id, checkpointId, objective, createdAt: at });
    return { id, objective };
  }));
  const after = fixture.sqlRequests;
  const result = await send("load", { includeAgentTasks: true });
  expect(fixture.sqlRequests - after).toBe(baseline + 1);
  expect(result.runs).toEqual(expect.arrayContaining(tasks.slice(0, 3).map((task) => expect.objectContaining(task))));
  expect(result.runs.find(({ id }: { id: string }) => id === tasks[3].id)).not.toHaveProperty("objective");
});

it("batches history observations and hides entries without access", async () => {
  const actor = await authorizeProject("99", "reviewer");
  await captureAutomaticSource(actor, { kind: "jira", id: ticket.id });
  const baseline = fixture.sqlRequests;
  const first = await send("checkpointHistory");
  const requests = fixture.sqlRequests - baseline;
  expect(first.checkpoints).toHaveLength(1);

  pageVersion = 1;
  await captureAutomaticSource(actor, page);
  pageVersion = 2;
  await captureAutomaticSource(actor, page);
  allowedPage = false;
  const before = fixture.sqlRequests;
  const result = await send("checkpointHistory");
  expect(fixture.sqlRequests - before).toBe(requests);
  expect(result.checkpoints).toHaveLength(1);
  expect(result.hidden).toBe(2);
  expect(JSON.stringify(result)).not.toContain(pageTitle);
});

it("keeps milestones and project versions in history when a page is unreadable", async () => {
  const actor = await authorizeProject("99", "reviewer");
  const at = "2026-11-26T22:00:00.000Z";
  const milestoneId = crypto.randomUUID();
  const versionId = crypto.randomUUID();
  const common = { author: actor.id, startedAt: at, finishedAt: at, sources: [ticket, page] };
  await actor.store.insert("checkpoint", milestoneId, { ...common, id: milestoneId, name: "Checkout milestone" });
  await actor.store.insert("checkpoint", versionId, { ...common, id: versionId, name: "Project version", recordedAt: at });
  await captureAutomaticSource(actor, page);
  allowedPage = false;
  const history = await send("checkpointHistory");
  expect(history.checkpoints).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: milestoneId, name: "Checkout milestone" }),
    expect.objectContaining({ id: versionId, recordedAt: at }),
  ]));
  expect(history.hidden).toBe(1);
  const coverage = await send("coverage", { checkpointId: milestoneId });
  expect(coverage.unavailable).toBe(1);
});

it("loads saved agent task source names together and excludes unreadable pages", async () => {
  const actor = await authorizeProject("99", "reviewer");
  const jira = await captureAutomaticSource(actor, { kind: "jira", id: ticket.id });
  const confluence = await captureAutomaticSource(actor, page);
  const projectVersion = await send("openProjectState", { captureId: confluence.id });
  const loadNames = (checkpointId: string) =>
    send("checkpointSummary", { checkpointId, includeAgentSources: true });

  const beforeSingle = fixture.sqlRequests;
  const single = await loadNames(jira.id);
  const singleReads = fixture.sqlRequests - beforeSingle;
  expect(single.readableSources).toEqual([expect.objectContaining({ source: ticket })]);

  const beforeProject = fixture.sqlRequests;
  const complete = await loadNames(projectVersion.id);
  expect(fixture.sqlRequests - beforeProject).toBe(singleReads);
  expect(complete.readableSources).toEqual(expect.arrayContaining([
    expect.objectContaining({ source: ticket }),
    expect.objectContaining({ source: page, title: pageTitle }),
  ]));

  allowedPage = false;
  const restricted = await loadNames(projectVersion.id);
  expect(restricted.readableSources).toEqual(single.readableSources);
  expect(JSON.stringify(restricted)).not.toContain(pageTitle);
});

it("loads only accessible names for the saved milestone selection", async () => {
  const scope = await send("saveScope", { issues: ["PAY-1"], pages: [page.id], revision: 0 });
  const selected = await send("milestoneSources");
  expect(selected).toEqual({
    sources: [
      { source: page, label: pageTitle },
      { source: ticket, label: "PAY-1 · " + jiraTitle },
    ],
    unavailable: 0,
    revision: scope.revision,
  });

  allowedPage = false;
  expect(await send("milestoneSources")).toEqual({
    sources: [{ source: ticket, label: "PAY-1 · " + jiraTitle }],
    unavailable: 1,
    revision: scope.revision,
  });
  admin = false;
  await expect(send("capture", { name: "Checkout launch", requestId: crypto.randomUUID(), scopeRevision: scope.revision }))
    .rejects.toThrow("administrator");
});

it("lets a Jira admin turn on tracking in a project with no project admin", async () => {
  admin = false;
  await expect(send("enableTracking")).rejects.toThrow("administrator");
  jiraAdmin = true;
  await expect(send("enableTracking")).resolves.toMatchObject({ enabled: true });
});

describe("Codegeist release review", () => {
  const ruleA = "Only release leads can approve a rollout.";
  const ruleB = "Keep deployment logs for 30 days.";
  const title = "Require release lead approval";
  const body = "Verify log retention for 30 days.";
  const cases = [
    [
      "Title rule replaced",
      "Any engineer can approve a rollout. " + ruleB,
      false,
      true,
    ],
    [
      "Description rule replaced",
      ruleA + " Delete logs after 14 days.",
      true,
      false,
    ],
    [
      "Both rules replaced",
      "Any engineer can approve a rollout. Delete logs after 14 days.",
      false,
      false,
    ],
    [
      "Unrelated note added",
      "Owner: Platform. " + ruleA + " " + ruleB,
      true,
      true,
    ],
    ["Access revoked", ruleA + " " + ruleB, false, false],
    // Characterization only: finding a unique sentence does not prove that the rule
    // still applies. Never publish in the exception or archived-text scenarios.
    [
      "Exception appended",
      ruleA +
        " " +
        ruleB +
        " Exception: release logs for test systems must be deleted after 24 hours.",
      true,
      true,
    ],
    [
      "Inline archive label",
      "Current rules: any engineer may approve. Delete logs after 14 days. Archived rules: " +
        ruleA +
        " " +
        ruleB,
      false,
      true,
    ],
    [
      "Archived rules in separate paragraphs",
      "Current rules: any engineer may approve. Delete logs after 14 days.|Archived rules|" +
        ruleA +
        "|" +
        ruleB,
      true,
      true,
    ],
    ["Duplicate quote", ruleA + " " + ruleB + " " + ruleB, true, false],
  ] as const;
  for (const [scenario, updated, titleReady, bodyReady] of cases) {
    it(scenario, async () => {
      jiraTitle = "Verify rollout";
      jiraBody = adf("Check deployment.");
      pageTitle = "Release readiness";
      pageBody = adf(ruleA + " " + ruleB);
      const { branchId } = await savedBranch();
      const runId = crypto.randomUUID();
      await send("openRun", {
        requestId: runId,
        branchId,
        expectedRevision: 0,
        objective: "Update release approval and log retention checks",
      });
      const tool = { projectId: "99", runId };
      const principal = { principal: { accountId: "reviewer" } };
      const context = JSON.parse(
        await toolReadContext(
          { ...tool, sourceKind: "confluence", sourceId: "201" },
          principal,
        ),
      );
      expect(JSON.stringify(context)).toContain(ruleA);
      const draft = JSON.parse(
        await toolSaveDraft(
          {
            ...tool,
            expectedRevision: "0",
            requestId: crypto.randomUUID(),
            changeJson: JSON.stringify({
              source: ticket,
              title,
              body,
              citations: {
                title: [{ source: page, quote: ruleA, required: true }],
                body: [{ source: page, quote: ruleB, required: true }],
              },
            }),
          },
          principal,
        ),
      );
      expect(draft.revision).toBe(1);
      const proposalId = crypto.randomUUID();
      const proposal = JSON.parse(
        await toolSubmitProposal(
          {
            ...tool,
            requestId: proposalId,
            expectedRevision: "1",
            name: "Release readiness checks",
          },
          principal,
        ),
      );
      expect(proposal.id).toBe(proposalId);
      pageVersion++;
      pageBody = {
        ...adf(""),
        content: updated.split("|").flatMap((t) => adf(t).content),
      };
      if (scenario === "Access revoked") allowedPage = false;
      const { choices } = await send("previewProposal", { proposalId });
      expect(choices).toHaveLength(2);
      expect(writes).toEqual([]);
      expect(choices).toMatchObject([
        { field: "title", available: titleReady },
        { field: "body", available: bodyReady },
      ]);
      if (
        scenario === "Title rule replaced" ||
        scenario === "Description rule replaced"
      ) {
        const publicationId = crypto.randomUUID();
        await send("approve", {
          proposalId,
          requestId: publicationId,
          selection: choices.filter((x: any) => x.available),
          reason: "Publish only the field whose rule still applies.",
        });
        await expect(
          send("publishNext", { publicationId }),
        ).resolves.toMatchObject({ status: "applied" });
        expect(writes).toEqual(["Jira"]);
        expect(jiraTitle).toBe(titleReady ? title : "Verify rollout");
        expect(jiraBody).toEqual(adf(bodyReady ? body : "Check deployment."));
      }
    });
  }
});

it("says who made each saved change and credits an agent only for its approved edit", async () => {
  const insert = (kind: string, id: string, data: object, group = "") =>
    fixture.db!
      .prepare("INSERT INTO kinlet_workspace VALUES (?, ?, ?, ?, 1, ?, ?)")
      .run("99", kind, id, group, "2026-12-01T10:00:00Z", JSON.stringify(data));
  function save(source: { kind: string; id: string }, version: string) {
    const id = crypto.randomUUID();
    insert("checkpoint", id, {
      id,
      name: `Automatic ${source.kind === "jira" ? "Jira" : "Confluence"} capture`,
      sources: [source],
      startedAt: "2026-12-01T10:00:00Z",
      finishedAt: "2026-12-01T10:00:00Z",
      author: "admin",
    });
    insert(
      "observation",
      `${id}:${source.kind}:${source.id}`,
      { status: "captured", version: { source, key: "PAY-1", title: "Checkout", body: null, version } },
      id,
    );
    return id;
  }
  const created = save(ticket, "2026-12-01T09:00:00.400Z");
  const byAgent = save(ticket, "2026-12-01T10:00:02.000Z");
  const sameWindow = save(ticket, "2026-12-01T10:00:03.500Z");
  const later = save(ticket, "2026-12-01T11:00:00.000Z");
  const unexplained = save(ticket, "2026-12-01T12:00:00.000Z");
  const pageEdit = save(page, "2");

  const [runId, proposalId] = [crypto.randomUUID(), crypto.randomUUID()];
  insert("run", runId, { id: runId, agentName: "Codex" });
  insert("proposal", proposalId, { id: proposalId, runId, changes: [] });
  insert("publication", crypto.randomUUID(), {
    proposalId,
    approver: "reviewer",
    approvedAt: "2026-12-01T10:00:00Z",
    reason: "Rule still applies.",
    steps: [{ source: ticket, fields: ["body"], status: "applied", checkedAt: "2026-12-01T10:00:04Z" }],
  });

  const ana = { accountId: "ana", displayName: "Ana Torres" };
  const me = { accountId: "reviewer", displayName: "Reviewer" };
  const jira = fixture.jira.getMockImplementation()!;
  let failLog = false;
  fixture.jira.mockImplementation(async (path, request) => {
    if (path.includes("expand=changelog"))
      return failLog ? new Response(null, { status: 500 }) : Response.json({
        fields: { created: "2026-12-01T09:00:00.000Z", creator: ana },
        changelog: {
          histories: [
            { created: "2026-12-01T11:00:00.000Z", author: me, items: [{ field: "summary" }, { field: "Sprint" }] },
            { created: "2026-12-01T10:00:03.500Z", author: ana, items: [{ field: "description" }] },
            { created: "2026-12-01T10:00:02.000Z", author: me, items: [{ field: "description" }] },
          ],
        },
      });
    if (path === "/rest/api/3/user?accountId=ana") return Response.json(ana);
    return jira(path, request);
  });
  const confluence = fixture.confluence.getMockImplementation()!;
  fixture.confluence.mockImplementation(async (path, request) =>
    allowedPage && path.includes("/201/versions")
      ? Response.json({
          results: [
            { number: 2, createdAt: "2026-12-01T10:30:00Z", authorId: "ana" },
            { number: 1, createdAt: "2026-12-01T08:00:00Z", authorId: "ana" },
          ],
        })
      : confluence(path, request),
  );

  const milestone = crypto.randomUUID();
  insert("checkpoint", milestone, {
    id: milestone, name: "Before launch", sources: [ticket], author: "ana",
    startedAt: "2026-12-01T10:00:00Z", finishedAt: "2026-12-01T10:00:05Z",
  });
  const ids = [created, byAgent, sameWindow, later, unexplained, pageEdit, milestone];
  const { changes } = await send("historyChanges", { ids });
  expect(changes[created]).toMatchObject({ action: "created", you: false, who: "Ana Torres" });
  expect(changes[byAgent]).toMatchObject({
    action: "edited", you: true, fields: ["description"],
    kinlet: { fromAgent: true, agentName: "Codex" },
  });
  // Someone else's edit in the same seconds, and my own later edit, aren't the agent's.
  expect(changes[sameWindow]).toMatchObject({ who: "Ana Torres", fields: ["description"] });
  expect(changes[sameWindow]).not.toHaveProperty("kinlet");
  expect(changes[later]).toMatchObject({ you: true, fields: ["title", "details"] });
  expect(changes[later]).not.toHaveProperty("kinlet");
  expect(changes).not.toHaveProperty(unexplained);
  expect(changes[milestone]).toMatchObject({ action: "saved", you: false, who: "Ana Torres" });
  expect(changes[pageEdit]).toMatchObject({ action: "edited", who: "Ana Torres", fields: [] });

  allowedPage = false;
  failLog = true;
  expect(Object.keys((await send("historyChanges", { ids })).changes)).toEqual([milestone]);
});
