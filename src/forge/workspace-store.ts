import sql, { migrationRunner, type UpdateQueryResponse } from "@forge/sql";
import type { Branch, Checkpoint, Observation, SourceRef, WorkspacePublication } from "../domain/workspace";

export type WorkspaceRow<T> = {
  id: string;
  group_id: string;
  seq: number;
  data: T;
};
type SqlRow = Omit<WorkspaceRow<unknown>, "data"> & { payload: string };
type HistoryRow = SqlRow & { ordered_at: string };
export type HistoryCursor = { at: string; id: string };
export const projectStateSourceLimit = 40;

// The installation owns the SQL database. Every record is further isolated by Jira project.
const table = `CREATE TABLE IF NOT EXISTS kinlet_workspace (
  project_id VARCHAR(20) NOT NULL,
  kind VARCHAR(24) NOT NULL,
  id VARCHAR(100) NOT NULL,
  group_id VARCHAR(100) NOT NULL,
  seq INT NOT NULL,
  ordered_at VARCHAR(30) NOT NULL,
  payload MEDIUMTEXT NOT NULL,
  PRIMARY KEY (project_id, kind, id),
  INDEX kinlet_workspace_group (project_id, kind, group_id, seq),
  INDEX kinlet_workspace_recent (project_id, kind, ordered_at, id)
)`;

export function migrateWorkspace() {
  return migrationRunner.enqueue("kinlet_workspace_v1", table).run();
}

// Scheduled jobs have no project context; enumerate only explicitly enabled
// tracking registrations. The installation remains the outer isolation boundary.
export async function trackingProjects(after = "") {
  const { rows } = await sql
    .prepare<{ project_id: string }>(
      "SELECT project_id FROM kinlet_workspace WHERE kind = ? AND id = ? AND project_id > ? AND JSON_UNQUOTE(JSON_EXTRACT(payload, '$.enabled')) = 'true' ORDER BY project_id ASC LIMIT 25",
    )
    .bindParams("tracking", "current", after)
    .execute();
  return rows.map(({ project_id }) => project_id);
}

// Prefer the projects that have gone longest without a reconciliation step.
export async function dueTrackingProjects(before: string) {
  const { rows } = await sql
    .prepare<{ project_id: string }>(
      `SELECT project_id FROM kinlet_workspace
       WHERE kind = 'tracking' AND id = 'current'
         AND JSON_UNQUOTE(JSON_EXTRACT(payload, '$.enabled')) = 'true'
         AND COALESCE(JSON_UNQUOTE(JSON_EXTRACT(payload, '$.lastReconcileFailureAt')), '') <= ?
         AND (
           JSON_EXTRACT(payload, '$.counts') IS NOT NULL
           OR COALESCE(JSON_UNQUOTE(JSON_EXTRACT(payload, '$.lastSuccessfulSync')), '') <= ?
         )
       ORDER BY COALESCE(JSON_UNQUOTE(JSON_EXTRACT(payload, '$.lastReconciledAt')), ''), project_id
       LIMIT 25`,
    )
    .bindParams(before, before)
    .execute();
  return rows.map(({ project_id }) => project_id);
}

// Forge SQL development databases have a finite installation-wide quota.
// Check the total payload, including legacy records, before adding new
// automatic history. This is conservative and never deletes saved work.
export async function workspacePayloadBytes() {
  const { rows } = await sql
    .prepare<{ bytes: number | string }>(
      "SELECT COALESCE(SUM(LENGTH(payload)), 0) AS bytes FROM kinlet_workspace",
    )
    .execute();
  const bytes = Number(rows[0]?.bytes);
  if (!Number.isSafeInteger(bytes) || bytes < 0)
    throw new Error("Could not check the workspace storage usage.");
  return bytes;
}

function decode<T>(row: SqlRow): WorkspaceRow<T> {
  return {
    id: row.id,
    group_id: row.group_id,
    seq: row.seq,
    data: JSON.parse(row.payload) as T,
  };
}

function rowLimit(limit: number) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50)
    throw new Error("Request between 1 and 50 workspace records.");
  // Forge SQL rejects a bound parameter in LIMIT.
  return limit;
}

export function projectStore(project: string) {
  return {
    async get<T>(kind: string, id: string) {
      const { rows } = await sql
        .prepare<SqlRow>(
          "SELECT id, group_id, seq, payload FROM kinlet_workspace WHERE project_id = ? AND kind = ? AND id = ?",
        )
        .bindParams(project, kind, id)
        .execute();
      return rows[0] ? decode<T>(rows[0]) : undefined;
    },
    async recent<T>(kind: string, before = "9999", limit = 25) {
      const { rows } = await sql
        .prepare<SqlRow>(
          `SELECT id, group_id, seq, payload FROM kinlet_workspace WHERE project_id = ? AND kind = ? AND ordered_at < ? ORDER BY ordered_at DESC, id DESC LIMIT ${rowLimit(limit)}`,
        )
        .bindParams(project, kind, before)
        .execute();
      return rows.map(decode<T>);
    },
    async latestVerifiedTaskPublication(taskId: string) {
      const candidate = (status: string) =>
        JSON.stringify({ source: { kind: "jira", id: taskId }, status });
      const { rows } = await sql.prepare<{ payload: string }>(
        `SELECT payload FROM kinlet_workspace
         WHERE project_id = ? AND kind = 'publication'
           AND (JSON_CONTAINS(payload, ?, '$.steps') OR JSON_CONTAINS(payload, ?, '$.steps'))
         ORDER BY ordered_at DESC, id DESC
         LIMIT 1`,
      ).bindParams(project, candidate("applied"), candidate("already_present")).execute();
      return rows[0] ? JSON.parse(rows[0].payload) as WorkspacePublication : undefined;
    },
    async publicationsCiting(source: SourceRef, cursor?: HistoryCursor) {
      const boundary = cursor ?? { at: "9999", id: "~" };
      const candidate = (status: string) =>
        JSON.stringify({ status, source: { kind: "jira" }, citations: [{ source }] });
      const { rows } = await sql
        .prepare<HistoryRow>(
          `SELECT id, group_id, seq, payload, ordered_at
           FROM kinlet_workspace
           WHERE project_id = ? AND kind = 'publication'
             AND (ordered_at < ? OR (ordered_at = ? AND id < ?))
             AND (JSON_CONTAINS(payload, ?, '$.steps') OR JSON_CONTAINS(payload, ?, '$.steps'))
           ORDER BY ordered_at DESC, id DESC LIMIT 13`,
        )
        .bindParams(project, boundary.at, boundary.at, boundary.id,
          candidate("applied"), candidate("already_present"))
        .execute();
      const entries = rows.slice(0, 12);
      const last = entries.at(-1);
      return {
        entries: entries.map(decode<WorkspacePublication>),
        next: rows.length > 12 && last ? { at: last.ordered_at, id: last.id } : null,
      };
    },
    async verifiedRepairPublications(proposalId: string) {
      // Follow only descendants of this proposal. Unrelated recent activity
      // cannot push a verified repair out of these results.
      const { rows } = await sql
        .prepare<{ payload: string }>(
          `WITH RECURSIVE follow_ups (id, project_id, branch_id, depth) AS (
             SELECT id, project_id, JSON_UNQUOTE(JSON_EXTRACT(payload, '$.branchId')), 0
             FROM kinlet_workspace
             WHERE project_id = ? AND kind = 'proposal' AND id = ?
             UNION ALL
             SELECT child.id, child.project_id,
                    JSON_UNQUOTE(JSON_EXTRACT(child.payload, '$.branchId')), parent.depth + 1
             FROM follow_ups parent
             JOIN kinlet_workspace child
               ON child.project_id = parent.project_id AND child.kind = 'proposal'
                 AND JSON_UNQUOTE(JSON_EXTRACT(child.payload, '$.predecessorId')) = parent.id
             WHERE parent.depth < 8
           )
           SELECT receipt.payload
           FROM follow_ups follow_up
           JOIN kinlet_workspace repair_branch
             ON repair_branch.project_id = follow_up.project_id
               AND repair_branch.kind = 'branch' AND repair_branch.id = follow_up.branch_id
           JOIN kinlet_workspace receipt
             ON receipt.project_id = follow_up.project_id AND receipt.kind = 'publication'
               AND JSON_UNQUOTE(JSON_EXTRACT(receipt.payload, '$.proposalId')) = follow_up.id
           WHERE follow_up.depth > 0
             AND JSON_EXTRACT(repair_branch.payload, '$.repair') IS NOT NULL
             AND JSON_LENGTH(JSON_EXTRACT(receipt.payload, '$.steps')) = 1
             AND JSON_UNQUOTE(JSON_EXTRACT(receipt.payload, '$.steps[0].status'))
               IN ('applied', 'already_present')
           ORDER BY JSON_UNQUOTE(JSON_EXTRACT(receipt.payload, '$.steps[0].checkedAt')) DESC,
                    receipt.ordered_at DESC, receipt.id DESC
           LIMIT 25`,
        )
        .bindParams(project, proposalId)
        .execute();
      return rows.map(
        ({ payload }) => JSON.parse(payload) as WorkspacePublication,
      );
    },
    async historyPage<T>(kind: string, cursor?: HistoryCursor) {
      const boundary = cursor ?? { at: "9999", id: "~" };
      const { rows } = await sql
        .prepare<HistoryRow>(
          "SELECT id, group_id, seq, payload, ordered_at FROM kinlet_workspace WHERE project_id = ? AND kind = ? AND (ordered_at < ? OR (ordered_at = ? AND id < ?)) ORDER BY ordered_at DESC, id DESC LIMIT 26",
        )
        .bindParams(project, kind, boundary.at, boundary.at, boundary.id)
        .execute();
      const visible = rows.slice(0, 25);
      const last = visible[visible.length - 1];
      return {
        entries: visible.map(decode<T>),
        next:
          rows.length > 25 && last
            ? { at: last.ordered_at, id: last.id }
            : null,
      };
    },
    async latestAutomaticCheckpoint() {
      const { rows } = await sql.prepare<SqlRow>(
        `SELECT id, group_id, seq, payload FROM kinlet_workspace
         WHERE project_id = ? AND kind = 'checkpoint'
           AND JSON_UNQUOTE(JSON_EXTRACT(payload, '$.name')) IN ('Automatic Jira capture', 'Automatic Confluence capture')
           AND JSON_LENGTH(JSON_EXTRACT(payload, '$.sources')) = 1
           AND JSON_UNQUOTE(JSON_EXTRACT(payload, '$.finishedAt')) IS NOT NULL
         ORDER BY JSON_UNQUOTE(JSON_EXTRACT(payload, '$.finishedAt')) DESC, id DESC LIMIT 1`,
      ).bindParams(project).execute();
      return rows[0] ? decode<Checkpoint>(rows[0]).data : undefined;
    },
    async recordedSourceCheckpoints(at: string) {
      // Select the latest completed observation per source, including legacy
      // automatic captures. Only IDs travel back from SQL.
      const { rows } = await sql
        .prepare<{ source_key: string; checkpoint_id: string }>(
          `
          SELECT source_key, checkpoint_id
          FROM (
            SELECT SUBSTR(o.id, 38) AS source_key, c.id AS checkpoint_id,
              JSON_UNQUOTE(JSON_EXTRACT(c.payload, '$.finishedAt')) AS finished,
              ROW_NUMBER() OVER (
                PARTITION BY SUBSTR(o.id, 38)
                ORDER BY JSON_UNQUOTE(JSON_EXTRACT(c.payload, '$.finishedAt')) DESC, c.id DESC
              ) AS source_rank
            FROM kinlet_workspace c
            JOIN kinlet_workspace o
              ON o.project_id = c.project_id AND o.kind = 'observation' AND o.group_id = c.id
            WHERE c.project_id = ? AND c.kind = 'checkpoint' AND c.ordered_at <= ?
              AND JSON_UNQUOTE(JSON_EXTRACT(c.payload, '$.name')) IN ('Automatic Jira capture', 'Automatic Confluence capture')
              AND JSON_LENGTH(JSON_EXTRACT(c.payload, '$.sources')) = 1
              AND JSON_UNQUOTE(JSON_EXTRACT(c.payload, '$.finishedAt')) <= ?
              AND JSON_UNQUOTE(JSON_EXTRACT(o.payload, '$.status')) = 'captured'
          ) ranked
          WHERE source_rank = 1
          ORDER BY finished DESC, checkpoint_id DESC, source_key ASC
          LIMIT ${rowLimit(projectStateSourceLimit + 1)}`.trim(),
        )
        .bindParams(project, at, at)
        .execute();
      return rows;
    },
    async revisions<T>(kind: string, group: string, limit = 1) {
      const { rows } = await sql
        .prepare<SqlRow>(
          `SELECT id, group_id, seq, payload FROM kinlet_workspace WHERE project_id = ? AND kind = ? AND group_id = ? ORDER BY seq DESC LIMIT ${rowLimit(limit)}`,
        )
        .bindParams(project, kind, group)
        .execute();
      return rows.map(decode<T>);
    },
    async observationsById(ids: string[]) {
      if (!ids.length) return [];
      const placeholders = ids.map(() => "?").join(", ");
      const { rows } = await sql.prepare<SqlRow>(
        "SELECT id, group_id, seq, payload FROM kinlet_workspace WHERE project_id = ? AND kind = 'observation' AND id IN (" + placeholders + ")",
      ).bindParams(project, ...ids).execute();
      return rows.map(decode<Observation>);
    },
    async checkpointsById(ids: string[]) {
      if (!ids.length) return [];
      const placeholders = ids.map(() => "?").join(", ");
      const { rows } = await sql.prepare<SqlRow>(
        `SELECT id, group_id, seq, payload FROM kinlet_workspace WHERE project_id = ? AND kind = 'checkpoint' AND id IN (${placeholders})`,
      ).bindParams(project, ...ids).execute();
      return rows.map(decode<Checkpoint>);
    },
    async branchRevisionHeads(branchIds: string[]) {
      if (!branchIds.length) return new Map<string, number>();
      const placeholders = branchIds.map(() => "?").join(", ");
      const { rows } = await sql
        .prepare<{ group_id: string; revision: number }>(
          `SELECT group_id, MAX(seq) AS revision FROM kinlet_workspace WHERE project_id = ? AND kind = 'revision' AND group_id IN (${placeholders}) GROUP BY group_id`,
        )
        .bindParams(project, ...branchIds)
        .execute();
      return new Map(
        rows.map(({ group_id, revision }) => [group_id, revision]),
      );
    },
    async repairBranches(proposalId: string) {
      const { rows } = await sql
        .prepare<SqlRow>(
          `SELECT id, group_id, seq, payload FROM kinlet_workspace
           WHERE project_id = ? AND kind = 'branch'
             AND JSON_UNQUOTE(JSON_EXTRACT(payload, '$.repair.proposalId')) = ?
           ORDER BY ordered_at DESC, id DESC LIMIT 25`,
        )
        .bindParams(project, proposalId)
        .execute();
      return rows.map(decode<Branch>);
    },
    async revisionList(kind: string, group: string) {
      const { rows } = await sql
        .prepare<{ seq: number; ordered_at: string }>(
          "SELECT seq, ordered_at FROM kinlet_workspace WHERE project_id = ? AND kind = ? AND group_id = ? ORDER BY seq DESC LIMIT 50",
        )
        .bindParams(project, kind, group)
        .execute();
      return rows;
    },
    async insert<T>(kind: string, id: string, data: T, group = "", seq = 1) {
      try {
        await sql
          .prepare<UpdateQueryResponse>(
            "INSERT INTO kinlet_workspace (project_id, kind, id, group_id, seq, ordered_at, payload) VALUES (?, ?, ?, ?, ?, ?, ?)",
          )
          .bindParams(
            project,
            kind,
            id,
            group,
            seq,
            new Date().toISOString(),
            JSON.stringify(data),
          )
          .execute();
        return true;
      } catch (error) {
        if (await this.get(kind, id)) return false;
        throw error;
      }
    },
    async remove<T>(kind: string, id: string, contents: T) {
      await sql
        .prepare<UpdateQueryResponse>(
          "DELETE FROM kinlet_workspace WHERE project_id = ? AND kind = ? AND id = ? AND payload = ?",
        )
        .bindParams(project, kind, id, JSON.stringify(contents))
        .execute();
    },
    async replace<T>(kind: string, id: string, seq: number, data: T) {
      const { rows } = await sql
        .prepare<UpdateQueryResponse>(
          "UPDATE kinlet_workspace SET payload = ?, seq = seq + 1 WHERE project_id = ? AND kind = ? AND id = ? AND seq = ?",
        )
        .bindParams(JSON.stringify(data), project, kind, id, seq)
        .execute();
      return rows.affectedRows === 1;
    },
  };
}

export type WorkspaceStore = ReturnType<typeof projectStore>;
