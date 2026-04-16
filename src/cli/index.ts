#!/usr/bin/env node

import { Command, CommanderError } from "commander";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { loadConfig } from "../config/load-config.js";
import { createOrchestrator } from "../scheduler/orchestrator.js";
import { StateStore } from "../state/store.js";

export interface CliResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export async function runCli(argv: string[]): Promise<CliResult> {
  let stdout = "";
  let stderr = "";
  const writeOut = (message: string) => {
    stdout += message;
  };
  const writeErr = (message: string) => {
    stderr += message;
  };

  const program = new Command()
    .name("scheduler")
    .showHelpAfterError()
    .exitOverride()
    .configureOutput({ writeOut, writeErr });

  program
    .command("validate-config")
    .option("-c, --config <path>", "Path to the config file", "automations.config.yaml")
    .action(async (options) => {
      const config = await loadConfig({ configPath: options.config, env: process.env });
      writeOut(
        `Validated ${config.jobs.length} job(s): ${config.jobs.map((job) => job.id).join(", ")}\n`,
      );
    });

  program
    .command("list")
    .option("-c, --config <path>", "Path to the config file", "automations.config.yaml")
    .option("--now <iso>", "Override the evaluation time")
    .action(async (options) => {
      const { orchestrator } = await createApplication(options.config);
      const now = options.now ? new Date(options.now) : new Date();
      const rows = orchestrator.listJobs(now);
      for (const row of rows) {
        writeOut(
          `${row.jobId}\t${row.due ? "due" : "idle"}\t${row.nextDueAt.toISOString()}\t${row.cwd}\n`,
        );
      }
    });

  program
    .command("run")
    .argument("<jobId>")
    .option("-c, --config <path>", "Path to the config file", "automations.config.yaml")
    .option("--dry-run", "Skip hooks and Copilot execution", false)
    .option("--now <iso>", "Override the execution time")
    .action(async (jobId, options) => {
      const { orchestrator } = await createApplication(options.config);
      const now = options.now ? new Date(options.now) : new Date();
      const result = await orchestrator.runJobById({
        jobId,
        trigger: "manual",
        now,
        dryRun: options.dryRun,
      });
      writeOut(`${result.runId}\t${jobId}\t${result.status}\t${result.summary}\n`);
    });

  program
    .command("run-due")
    .option("-c, --config <path>", "Path to the config file", "automations.config.yaml")
    .option("--dry-run", "Skip hooks and Copilot execution", false)
    .option("--now <iso>", "Override the execution time")
    .action(async (options) => {
      const { orchestrator } = await createApplication(options.config);
      const now = options.now ? new Date(options.now) : new Date();
      const results = await orchestrator.runDueJobs({
        now,
        dryRun: options.dryRun,
      });
      if (results.length === 0) {
        writeOut("No due jobs\n");
        return;
      }
      for (const result of results) {
        writeOut(
          `${result.runId}\t${result.jobId}\t${result.status}\t${result.scheduledFor.toISOString()}\t${result.workspace.path}\n`,
        );
      }
    });

  program
    .command("history")
    .argument("[jobId]")
    .option("-c, --config <path>", "Path to the config file", "automations.config.yaml")
    .action(async (jobId, options) => {
      const { store } = await createApplication(options.config);
      const runs = store.listRuns(jobId ? { jobId } : {});
      for (const run of runs) {
        writeOut(
          `${run.id}\t${run.jobId}\t${run.status}\t${run.startedAt}\t${run.summary ?? ""}\n`,
        );
      }
    });

  program
    .command("retry")
    .argument("<runId>")
    .option("-c, --config <path>", "Path to the config file", "automations.config.yaml")
    .option("--dry-run", "Skip hooks and Copilot execution", false)
    .option("--now <iso>", "Override the execution time")
    .action(async (runId, options) => {
      const { orchestrator } = await createApplication(options.config);
      const now = options.now ? new Date(options.now) : new Date();
      const result = await orchestrator.retryRun({
        runId,
        now,
        dryRun: options.dryRun,
      });
      writeOut(`${result.runId}\t${result.status}\t${result.summary}\n`);
    });

  try {
    await program.parseAsync(argv, { from: "user" });
    return { exitCode: 0, stdout, stderr };
  } catch (error) {
    if (error instanceof CommanderError) {
      return { exitCode: error.exitCode, stdout, stderr };
    }
    throw error;
  }
}

async function createApplication(configPath: string) {
  const config = await loadConfig({ configPath, env: process.env });
  const store = new StateStore(join(config.stateDir, "state.db"));
  store.initialize();
  const orchestrator = createOrchestrator({ config, store });
  return { config, store, orchestrator };
}

const isMain = import.meta.url === pathToFileURL(process.argv[1] ?? "").href;

if (isMain) {
  const result = await runCli(process.argv.slice(2));
  if (result.stdout) {
    process.stdout.write(result.stdout);
  }
  if (result.stderr) {
    process.stderr.write(result.stderr);
  }
  process.exitCode = result.exitCode;
}
