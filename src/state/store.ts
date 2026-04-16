import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";

import type { RunStatus, RunTrigger } from "../types/config.js";

export interface RunRow {
  id: string;
  jobId: string;
  status: RunStatus;
  trigger: RunTrigger;
  scheduledFor: string;
  startedAt: string;
  finishedAt?: string;
  summary?: string;
  configSnapshotId: string;
  attempt: number;
  originalRunId?: string;
  workspacePath?: string;
  errorMessage?: string;
}

export interface JobStateRow {
  jobId: string;
  lastScheduledFor?: Date;
  lastRunId?: string;
  lastStatus?: RunStatus;
  updatedAt?: Date;
}

export class StateStore {
  private readonly db: Database.Database;

  public constructor(private readonly dbPath: string) {
    mkdirSync(dirname(dbPath), { recursive: true });
    this.db = new Database(dbPath);
    this.db.pragma("journal_mode = WAL");
  }

  public initialize(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS config_snapshots (
        id TEXT PRIMARY KEY,
        job_id TEXT NOT NULL,
        source_path TEXT NOT NULL,
        content TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS runs (
        id TEXT PRIMARY KEY,
        job_id TEXT NOT NULL,
        status TEXT NOT NULL,
        trigger_type TEXT NOT NULL,
        scheduled_for TEXT NOT NULL,
        started_at TEXT NOT NULL,
        finished_at TEXT,
        summary TEXT,
        config_snapshot_id TEXT NOT NULL,
        attempt INTEGER NOT NULL,
        original_run_id TEXT,
        workspace_path TEXT,
        error_message TEXT
      );

      CREATE TABLE IF NOT EXISTS run_steps (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        phase TEXT NOT NULL,
        name TEXT NOT NULL,
        status TEXT NOT NULL,
        started_at TEXT NOT NULL,
        finished_at TEXT NOT NULL,
        exit_code INTEGER,
        log_path TEXT NOT NULL,
        summary TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS locks (
        job_id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        acquired_at TEXT NOT NULL,
        expires_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS artifacts (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        path TEXT NOT NULL,
        created_at TEXT NOT NULL,
        metadata_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS notifications (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        sink TEXT NOT NULL,
        status TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        error_message TEXT
      );

      CREATE TABLE IF NOT EXISTS job_state (
        job_id TEXT PRIMARY KEY,
        last_scheduled_for TEXT,
        last_run_id TEXT,
        last_status TEXT,
        updated_at TEXT NOT NULL
      );
    `);
  }

  public acquireLock(input: {
    jobId: string;
    runId: string;
    now: Date;
    ttlMs: number;
  }): { acquired: boolean } {
    this.db
      .prepare(`DELETE FROM locks WHERE expires_at <= ?`)
      .run(input.now.toISOString());

    const statement = this.db.prepare(`
      INSERT OR IGNORE INTO locks (job_id, run_id, acquired_at, expires_at)
      VALUES (?, ?, ?, ?)
    `);
    const expiresAt = new Date(input.now.getTime() + input.ttlMs).toISOString();
    const result = statement.run(
      input.jobId,
      input.runId,
      input.now.toISOString(),
      expiresAt,
    );

    return { acquired: result.changes === 1 };
  }

  public releaseLock(jobId: string, runId: string): void {
    this.db
      .prepare(`DELETE FROM locks WHERE job_id = ? AND run_id = ?`)
      .run(jobId, runId);
  }

  public insertConfigSnapshot(input: {
    jobId: string;
    sourcePath: string;
    content: string;
    createdAt: Date;
  }): string {
    const id = randomUUID();
    this.db
      .prepare(`
        INSERT INTO config_snapshots (id, job_id, source_path, content, created_at)
        VALUES (?, ?, ?, ?, ?)
      `)
      .run(
        id,
        input.jobId,
        input.sourcePath,
        input.content,
        input.createdAt.toISOString(),
      );
    return id;
  }

  public getConfigSnapshot(snapshotId: string): {
    id: string;
    jobId: string;
    content: string;
  } {
    const row = this.db
      .prepare(
        `SELECT id, job_id as jobId, content FROM config_snapshots WHERE id = ?`,
      )
      .get(snapshotId) as { id: string; jobId: string; content: string } | undefined;
    if (!row) {
      throw new Error(`Config snapshot ${snapshotId} was not found`);
    }
    return row;
  }

  public insertRun(input: {
    id: string;
    jobId: string;
    status: RunStatus;
    trigger: RunTrigger;
    scheduledFor: Date;
    startedAt: Date;
    configSnapshotId: string;
    attempt: number;
    originalRunId?: string;
    workspacePath?: string;
  }): void {
    this.db
      .prepare(`
        INSERT INTO runs (
          id, job_id, status, trigger_type, scheduled_for, started_at,
          config_snapshot_id, attempt, original_run_id, workspace_path
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        input.id,
        input.jobId,
        input.status,
        input.trigger,
        input.scheduledFor.toISOString(),
        input.startedAt.toISOString(),
        input.configSnapshotId,
        input.attempt,
        input.originalRunId ?? null,
        input.workspacePath ?? null,
      );
  }

  public finishRun(input: {
    id: string;
    status: RunStatus;
    finishedAt: Date;
    summary: string;
    errorMessage?: string;
    workspacePath?: string;
  }): void {
    this.db
      .prepare(`
        UPDATE runs
        SET status = ?, finished_at = ?, summary = ?, error_message = ?, workspace_path = COALESCE(?, workspace_path)
        WHERE id = ?
      `)
      .run(
        input.status,
        input.finishedAt.toISOString(),
        input.summary,
        input.errorMessage ?? null,
        input.workspacePath ?? null,
        input.id,
      );
  }

  public insertRunStep(input: {
    id: string;
    runId: string;
    phase: string;
    name: string;
    status: RunStatus;
    startedAt: Date;
    finishedAt: Date;
    exitCode: number | null;
    logPath: string;
    summary: string;
  }): void {
    this.db
      .prepare(`
        INSERT INTO run_steps (
          id, run_id, phase, name, status, started_at, finished_at, exit_code, log_path, summary
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        input.id,
        input.runId,
        input.phase,
        input.name,
        input.status,
        input.startedAt.toISOString(),
        input.finishedAt.toISOString(),
        input.exitCode,
        input.logPath,
        input.summary,
      );
  }

  public insertArtifact(input: {
    id: string;
    runId: string;
    kind: string;
    path: string;
    metadataJson: string;
    createdAt: Date;
  }): void {
    this.db
      .prepare(`
        INSERT INTO artifacts (id, run_id, kind, path, created_at, metadata_json)
        VALUES (?, ?, ?, ?, ?, ?)
      `)
      .run(
        input.id,
        input.runId,
        input.kind,
        input.path,
        input.createdAt.toISOString(),
        input.metadataJson,
      );
  }

  public insertNotification(input: {
    id: string;
    runId: string;
    sink: string;
    status: string;
    payloadJson: string;
    createdAt: Date;
    errorMessage?: string;
  }): void {
    this.db
      .prepare(`
        INSERT INTO notifications (id, run_id, sink, status, payload_json, created_at, error_message)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        input.id,
        input.runId,
        input.sink,
        input.status,
        input.payloadJson,
        input.createdAt.toISOString(),
        input.errorMessage ?? null,
      );
  }

  public updateJobState(input: {
    jobId: string;
    lastScheduledFor?: Date;
    lastRunId: string;
    lastStatus: RunStatus;
    updatedAt: Date;
  }): void {
    this.db
      .prepare(`
        INSERT INTO job_state (job_id, last_scheduled_for, last_run_id, last_status, updated_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(job_id) DO UPDATE SET
          last_scheduled_for = excluded.last_scheduled_for,
          last_run_id = excluded.last_run_id,
          last_status = excluded.last_status,
          updated_at = excluded.updated_at
      `)
      .run(
        input.jobId,
        input.lastScheduledFor?.toISOString() ?? null,
        input.lastRunId,
        input.lastStatus,
        input.updatedAt.toISOString(),
      );
  }

  public getJobState(jobId: string): JobStateRow | undefined {
    const row = this.db
      .prepare(
        `SELECT job_id as jobId, last_scheduled_for as lastScheduledFor, last_run_id as lastRunId, last_status as lastStatus, updated_at as updatedAt FROM job_state WHERE job_id = ?`,
      )
      .get(jobId) as
      | {
          jobId: string;
          lastScheduledFor: string | null;
          lastRunId: string | null;
          lastStatus: RunStatus | null;
          updatedAt: string;
        }
      | undefined;

    if (!row) {
      return undefined;
    }

    return {
      jobId: row.jobId,
      lastScheduledFor: row.lastScheduledFor
        ? new Date(row.lastScheduledFor)
        : undefined,
      lastRunId: row.lastRunId ?? undefined,
      lastStatus: row.lastStatus ?? undefined,
      updatedAt: new Date(row.updatedAt),
    };
  }

  public listRuns(options: { jobId?: string } = {}): RunRow[] {
    const query = options.jobId
      ? `SELECT id, job_id as jobId, status, trigger_type as trigger, scheduled_for as scheduledFor, started_at as startedAt, finished_at as finishedAt, summary, config_snapshot_id as configSnapshotId, attempt, original_run_id as originalRunId, workspace_path as workspacePath, error_message as errorMessage FROM runs WHERE job_id = ? ORDER BY started_at DESC, attempt DESC`
      : `SELECT id, job_id as jobId, status, trigger_type as trigger, scheduled_for as scheduledFor, started_at as startedAt, finished_at as finishedAt, summary, config_snapshot_id as configSnapshotId, attempt, original_run_id as originalRunId, workspace_path as workspacePath, error_message as errorMessage FROM runs ORDER BY started_at DESC, attempt DESC`;
    const statement = this.db.prepare(query);
    return (options.jobId
      ? statement.all(options.jobId)
      : statement.all()) as RunRow[];
  }

  public getRun(runId: string): RunRow {
    const row = this.db
      .prepare(
        `SELECT id, job_id as jobId, status, trigger_type as trigger, scheduled_for as scheduledFor, started_at as startedAt, finished_at as finishedAt, summary, config_snapshot_id as configSnapshotId, attempt, original_run_id as originalRunId, workspace_path as workspacePath, error_message as errorMessage FROM runs WHERE id = ?`,
      )
      .get(runId) as RunRow | undefined;
    if (!row) {
      throw new Error(`Run ${runId} was not found`);
    }
    return row;
  }
}
