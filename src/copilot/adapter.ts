import { appendFile, mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";

import type {
  AutomationConfig,
  CopilotRunContext,
  CopilotRunResult,
  JobConfig,
} from "../types/config.js";
import { runShellCommand } from "../utils/process.js";

export interface CopilotAdapter {
  run(context: CopilotRunContext): Promise<CopilotRunResult>;
}

export function createCopilotAdapter(
  _config: AutomationConfig,
  job: JobConfig,
): CopilotAdapter {
  switch (job.adapter.type) {
    case "mock":
      return new MockCopilotAdapter(job);
    case "sdk":
      return new SdkCopilotAdapter();
    case "cli":
      return new CliCopilotAdapter(job);
  }
}

export function renderPrompt(job: JobConfig, context: CopilotRunContext): string {
  const skillsBlock =
    job.skills.length > 0
      ? `Requested skills to use when relevant:\n${job.skills.map((skill) => `- ${skill}`).join("\n")}\n\n`
      : "";
  return [
    `You are running inside an unattended scheduler job.`,
    `Job ID: ${job.id}`,
    `Workspace: ${context.workspace.path}`,
    skillsBlock.trim(),
    `Task:\n${job.prompt}`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

class MockCopilotAdapter implements CopilotAdapter {
  public constructor(private readonly job: JobConfig) {}

  public async run(context: CopilotRunContext): Promise<CopilotRunResult> {
    const transcriptPath = join(
      context.workspace.artifactsDir,
      `copilot-${randomUUID()}.json`,
    );
    const startedAt = new Date();
    for (const write of this.job.adapter.type === "mock" ? this.job.adapter.writes : []) {
      const destination = join(context.workspace.path, write.path);
      await mkdir(dirname(destination), { recursive: true });
      if (write.append) {
        await appendFile(destination, write.content, "utf8");
      } else {
        await writeFile(destination, write.content, "utf8");
      }
    }
    const finishedAt = new Date();
    const response =
      this.job.adapter.type === "mock" ? this.job.adapter.response : "mock completed";
    await writeFile(
      transcriptPath,
      JSON.stringify({ response, prompt: context.prompt }, null, 2),
      "utf8",
    );
    return {
      status: this.job.adapter.type === "mock" && this.job.adapter.exitCode === 0 ? "success" : "failed",
      startedAt,
      finishedAt,
      exitCode: this.job.adapter.type === "mock" ? this.job.adapter.exitCode : 0,
      response,
      stdout: response,
      stderr: "",
      transcriptPath,
      summary: response,
    };
  }
}

class CliCopilotAdapter implements CopilotAdapter {
  public constructor(private readonly job: JobConfig) {}

  public async run(context: CopilotRunContext): Promise<CopilotRunResult> {
    const adapter = this.job.adapter;
    if (adapter.type !== "cli") {
      throw new Error("CLI adapter configuration is invalid");
    }

    const transcriptPath = join(context.workspace.artifactsDir, "copilot.json");
    const args = [
      "--prompt",
      context.prompt,
      "--add-dir",
      context.workspace.path,
      "--silent",
      "--no-color",
    ];
    if (adapter.allowAllTools) {
      args.push("--allow-all-tools");
    }
    if (adapter.allowAllPaths) {
      args.push("--allow-all-paths");
    }
    if (adapter.allowAllUrls) {
      args.push("--allow-all-urls");
    }
    if (this.job.agent) {
      args.push("--agent", this.job.agent);
    }
    if (adapter.outputFormat === "json") {
      args.push("--output-format", "json");
    }
    if (adapter.availableTools.length > 0) {
      args.push("--available-tools", adapter.availableTools.join(","));
    }

    const result = await runShellCommand({
      command: `${adapter.command} ${args.map(shellEscape).join(" ")}`,
      cwd: context.workspace.path,
      env: this.job.env,
      timeoutMs: this.job.timeoutMs,
      logPath: transcriptPath,
    });

    const response =
      adapter.outputFormat === "json"
        ? parseFinalAssistantMessage(result.stdout) ?? result.stdout.trim()
        : result.stdout.trim();

    return {
      status: result.exitCode === 0 ? "success" : "failed",
      startedAt: result.startedAt,
      finishedAt: result.finishedAt,
      exitCode: result.exitCode,
      response,
      stdout: result.stdout,
      stderr: result.stderr,
      transcriptPath,
      summary: response || "Copilot completed without a final assistant message",
    };
  }
}

class SdkCopilotAdapter implements CopilotAdapter {
  public async run(): Promise<CopilotRunResult> {
    if (process.env.COPILOT_SCHEDULER_ENABLE_SDK_BACKEND !== "1") {
      throw new Error(
        "The SDK-backed adapter is behind COPILOT_SCHEDULER_ENABLE_SDK_BACKEND=1 and is not enabled in v1",
      );
    }
    throw new Error("SDK-backed adapter is not implemented yet");
  }
}

function parseFinalAssistantMessage(stdout: string): string | undefined {
  const lines = stdout
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index];
    try {
      const parsed = JSON.parse(line) as {
        type?: string;
        data?: { content?: string };
      };
      if (parsed.type === "assistant.message" && parsed.data?.content) {
        return parsed.data.content;
      }
    } catch {
      continue;
    }
  }
  return undefined;
}

function shellEscape(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}
