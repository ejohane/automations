export type HookPhase = "pre" | "validate" | "post";
export type RunTrigger = "manual" | "scheduled" | "retry";
export type RunStatus = "pending" | "running" | "success" | "failed" | "skipped";
export type ConcurrencyPolicy = "forbid" | "allow";

export interface ScriptHook {
  name: string;
  command: string;
  timeoutMs: number;
  allowFailure: boolean;
  shell: string;
}

export interface CliAdapterConfig {
  type: "cli";
  command: string;
  outputFormat: "json" | "text";
  availableTools: string[];
  allowAllTools?: boolean;
  allowAllPaths?: boolean;
  allowAllUrls?: boolean;
}

export interface MockAdapterWrite {
  path: string;
  content: string;
  append: boolean;
}

export interface MockAdapterConfig {
  type: "mock";
  response: string;
  writes: MockAdapterWrite[];
  exitCode: number;
}

export interface SdkAdapterConfig {
  type: "sdk";
  model?: string;
}

export type AdapterConfig =
  | CliAdapterConfig
  | MockAdapterConfig
  | SdkAdapterConfig;

export interface JobConfig {
  id: string;
  schedule: string;
  cwd: string;
  baseRef?: string;
  agent?: string;
  skills: string[];
  prompt: string;
  timeoutMs: number;
  concurrency: { policy: ConcurrencyPolicy };
  output: { mode: "summary" | "patch" | "branch" | "pr-script" };
  hooks: Record<HookPhase, ScriptHook[]>;
  env: Record<string, string>;
  retries: { attempts: number; backoffMs: number };
  retention: { days: number };
  notifications: NotificationConfig[];
  adapter: AdapterConfig;
}

export interface NotificationLocalSummaryConfig {
  type: "local-summary";
}

export interface NotificationWebhookConfig {
  type: "webhook";
  urlEnv: string;
  headers: Record<string, string>;
}

export interface NotificationScriptConfig {
  type: "script";
  command: string;
  timeoutMs: number;
}

export type NotificationConfig =
  | NotificationLocalSummaryConfig
  | NotificationWebhookConfig
  | NotificationScriptConfig;

export interface AutomationConfig {
  version: number;
  sourcePath: string;
  rootDir: string;
  stateDir: string;
  trustedPaths: string[];
  jobs: JobConfig[];
}

export interface RunStepResult {
  id: string;
  phase: HookPhase | "copilot";
  name: string;
  status: RunStatus;
  startedAt: Date;
  finishedAt: Date;
  exitCode: number | null;
  logPath: string;
  summary: string;
}

export interface WorkspaceHandle {
  path: string;
  artifactsDir: string;
  metadataPath: string;
  type: "git-worktree" | "copy";
  sourcePath: string;
}

export interface CopilotRunContext {
  job: JobConfig;
  runId: string;
  workspace: WorkspaceHandle;
  prompt: string;
  now: Date;
}

export interface CopilotRunResult {
  status: RunStatus;
  startedAt: Date;
  finishedAt: Date;
  exitCode: number;
  response: string;
  stdout: string;
  stderr: string;
  transcriptPath: string;
  summary: string;
}

export interface JobRunResult {
  runId: string;
  jobId: string;
  status: RunStatus;
  summary: string;
  scheduledFor: Date;
  startedAt: Date;
  finishedAt: Date;
  workspace: WorkspaceHandle;
  summaryArtifactPath: string;
}
