import { access, mkdir, readFile } from "node:fs/promises";
import { dirname, isAbsolute, resolve } from "node:path";

import { CronExpressionParser } from "cron-parser";
import YAML from "yaml";
import { z } from "zod";

import type {
  AdapterConfig,
  AutomationConfig,
  JobConfig,
  NotificationConfig,
  ScriptHook,
} from "../types/config.js";

const envRefSchema = z
  .object({
    fromEnv: z.string().min(1),
    required: z.boolean().default(true),
    default: z.string().optional(),
  })
  .strict();

const hookSchema = z
  .object({
    name: z.string().min(1).optional(),
    command: z.string().min(1),
    timeoutMs: z.number().int().positive().default(300_000),
    allowFailure: z.boolean().default(false),
    shell: z.string().min(1).default("/bin/bash"),
  })
  .strict();

const notificationSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("local-summary") }).strict(),
  z
    .object({
      type: z.literal("webhook"),
      urlEnv: z.string().min(1),
      headers: z.record(z.string(), z.string()).default({}),
    })
    .strict(),
  z
    .object({
      type: z.literal("script"),
      command: z.string().min(1),
      timeoutMs: z.number().int().positive().default(300_000),
    })
    .strict(),
]);

const adapterSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("cli"),
      command: z.string().min(1).default("copilot"),
      outputFormat: z.enum(["json", "text"]).default("json"),
      availableTools: z.array(z.string().min(1)).default([]),
      allowAllTools: z.boolean().default(false),
      allowAllPaths: z.boolean().default(false),
      allowAllUrls: z.boolean().default(false),
    })
    .strict(),
  z
    .object({
      type: z.literal("mock"),
      response: z.string().default("mock completed"),
      writes: z
        .array(
          z
            .object({
              path: z.string().min(1),
              content: z.string(),
              append: z.boolean().default(false),
            })
            .strict(),
        )
        .default([]),
      exitCode: z.number().int().default(0),
    })
    .strict(),
  z
    .object({
      type: z.literal("sdk"),
      model: z.string().optional(),
    })
    .strict(),
]);

const jobSchema = z
  .object({
    id: z.string().min(1),
    schedule: z.string().min(1),
    cwd: z.string().min(1),
    baseRef: z.string().min(1).optional(),
    agent: z.string().min(1).optional(),
    skills: z.array(z.string().min(1)).default([]),
    prompt: z.string().min(1),
    timeoutMs: z.number().int().positive().default(300_000),
    concurrency: z
      .object({
        policy: z.enum(["forbid", "allow"]).default("forbid"),
      })
      .default({ policy: "forbid" }),
    output: z
      .object({
        mode: z
          .enum(["summary", "patch", "branch", "pr-script"])
          .default("summary"),
      })
      .default({ mode: "summary" }),
    hooks: z
      .object({
        pre: z.array(hookSchema).default([]),
        validate: z.array(hookSchema).default([]),
        post: z.array(hookSchema).default([]),
      })
      .default({ pre: [], validate: [], post: [] }),
    env: z.record(z.string(), envRefSchema).default({}),
    retries: z
      .object({
        attempts: z.number().int().positive().default(1),
        backoffMs: z.number().int().nonnegative().default(0),
      })
      .default({ attempts: 1, backoffMs: 0 }),
    retention: z
      .object({
        days: z.number().int().positive().default(7),
      })
      .default({ days: 7 }),
    notifications: z.array(notificationSchema).default([{ type: "local-summary" }]),
    adapter: adapterSchema.default({ type: "cli", command: "copilot", outputFormat: "json", availableTools: [] }),
  })
  .strict();

const configSchema = z
  .object({
    version: z.number().int().positive().default(1),
    stateDir: z.string().min(1).default(".scheduler"),
    trustedPaths: z.array(z.string().min(1)).optional(),
    jobs: z.array(jobSchema).min(1),
  })
  .strict();

export async function loadConfig(options: {
  configPath: string;
  env: NodeJS.ProcessEnv;
}): Promise<AutomationConfig> {
  const sourcePath = resolve(options.configPath);
  const rootDir = dirname(sourcePath);
  const rawText = await readFile(sourcePath, "utf8");
  const rawData = YAML.parse(rawText) ?? {};
  const parsed = configSchema.parse(rawData);

  const trustedPaths = (parsed.trustedPaths ?? [rootDir]).map((value) =>
    resolve(rootDir, value),
  );

  const seenIds = new Set<string>();
  const jobs: JobConfig[] = [];

  for (const rawJob of parsed.jobs) {
    if (seenIds.has(rawJob.id)) {
      throw new Error(`Duplicate job id "${rawJob.id}" in ${sourcePath}`);
    }
    seenIds.add(rawJob.id);

    CronExpressionParser.parse(rawJob.schedule);
    const cwd = resolve(rootDir, rawJob.cwd);
    ensureTrustedPath(cwd, trustedPaths, rawJob.id);
    await access(cwd);

    const env = resolveEnvironment(rawJob.env, options.env, rawJob.id);

    jobs.push({
      id: rawJob.id,
      schedule: rawJob.schedule,
      cwd,
      baseRef: rawJob.baseRef,
      agent: rawJob.agent,
      skills: rawJob.skills,
      prompt: rawJob.prompt,
      timeoutMs: rawJob.timeoutMs,
      concurrency: rawJob.concurrency,
      output: rawJob.output,
      hooks: normalizeHooks(rawJob.hooks),
      env,
      retries: rawJob.retries,
      retention: rawJob.retention,
      notifications: rawJob.notifications as NotificationConfig[],
      adapter: rawJob.adapter as AdapterConfig,
    });
  }

  const stateDir = resolve(rootDir, parsed.stateDir);
  await mkdir(stateDir, { recursive: true });

  return {
    version: parsed.version,
    sourcePath,
    rootDir,
    stateDir,
    trustedPaths,
    jobs,
  };
}

function ensureTrustedPath(
  candidatePath: string,
  trustedPaths: string[],
  jobId: string,
): void {
  const normalized = candidatePath.endsWith("/") ? candidatePath : `${candidatePath}/`;
  const trusted = trustedPaths.some((trustedPath) => {
    const base = trustedPath.endsWith("/") ? trustedPath : `${trustedPath}/`;
    return normalized === base || normalized.startsWith(base);
  });

  if (!trusted) {
    throw new Error(
      `Job "${jobId}" cwd ${candidatePath} is outside the configured trusted path allowlist`,
    );
  }
}

function resolveEnvironment(
  definitions: Record<string, { fromEnv: string; required: boolean; default?: string }>,
  env: NodeJS.ProcessEnv,
  jobId: string,
): Record<string, string> {
  const resolved: Record<string, string> = {};

  for (const [name, ref] of Object.entries(definitions)) {
    const value = env[ref.fromEnv] ?? ref.default;
    if (value === undefined && ref.required) {
      throw new Error(
        `Job "${jobId}" requires environment variable ${ref.fromEnv} for ${name}`,
      );
    }
    if (value !== undefined) {
      resolved[name] = value;
    }
  }

  return resolved;
}

function normalizeHooks(hooks: {
  pre: z.infer<typeof hookSchema>[];
  validate: z.infer<typeof hookSchema>[];
  post: z.infer<typeof hookSchema>[];
}): Record<"pre" | "validate" | "post", ScriptHook[]> {
  return {
    pre: hooks.pre.map(normalizeHook),
    validate: hooks.validate.map(normalizeHook),
    post: hooks.post.map(normalizeHook),
  };
}

function normalizeHook(
  hook: z.infer<typeof hookSchema>,
  index?: number,
): ScriptHook {
  return {
    name: hook.name ?? `step-${index ?? 0}`,
    command: hook.command,
    timeoutMs: hook.timeoutMs,
    allowFailure: hook.allowFailure,
    shell: isAbsolute(hook.shell) ? hook.shell : hook.shell,
  };
}
