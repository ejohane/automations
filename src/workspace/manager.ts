import { execFileSync, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { JobConfig, WorkspaceHandle } from "../types/config.js";

export async function prepareWorkspace(options: {
  stateDir: string;
  job: JobConfig;
  runId: string;
  now: Date;
}): Promise<WorkspaceHandle> {
  const workspacesRoot = join(options.stateDir, "workspaces");
  const workspaceRoot = join(workspacesRoot, options.runId);
  const artifactsDir = join(options.stateDir, "artifacts", options.runId);
  const metadataPath = join(workspaceRoot, "workspace.json");
  let workspacePath = join(workspaceRoot, "workspace");
  let tempRoot: string | undefined;

  await mkdir(workspaceRoot, { recursive: true });
  await mkdir(artifactsDir, { recursive: true });

  let type: WorkspaceHandle["type"] = "copy";
  if (canCreateGitWorktree(options.job.cwd)) {
    if (isNestedPath(workspacePath, options.job.cwd)) {
      tempRoot = await mkdtemp(join(tmpdir(), "scheduler-workspace-"));
      workspacePath = join(tempRoot, "workspace");
    }
    const head = execFileSync("git", ["-C", options.job.cwd, "rev-parse", "HEAD"], {
      encoding: "utf8",
    }).trim();
    const ref = options.job.baseRef ?? head;
    execFileSync(
      "git",
      ["-C", options.job.cwd, "worktree", "add", "--detach", workspacePath, ref],
      { stdio: "ignore" },
    );
    type = "git-worktree";
  } else {
    if (isNestedPath(workspacePath, options.job.cwd)) {
      const copyRoot = await mkdtemp(join(tmpdir(), "scheduler-workspace-"));
      workspacePath = copyRoot;
    }
    await BunFsCopy.copy(options.job.cwd, workspacePath);
  }

  const metadata: {
    createdAt: string;
    runId: string;
    sourcePath: string;
    workspacePath: string;
    type: string;
    tempRoot?: string;
  } = {
    createdAt: options.now.toISOString(),
    runId: options.runId,
    sourcePath: options.job.cwd,
    workspacePath,
    type,
  };
  if (tempRoot !== undefined) {
    metadata.tempRoot = tempRoot;
  }
  await writeFile(metadataPath, JSON.stringify(metadata, null, 2), "utf8");

  return {
    path: workspacePath,
    artifactsDir,
    metadataPath,
    type,
    sourcePath: options.job.cwd,
  };
}

export async function captureWorkspaceArtifacts(options: {
  workspace: WorkspaceHandle;
  runId: string;
}): Promise<{ diffPath: string; patchPath: string }> {
  const diffPath = join(options.workspace.artifactsDir, "workspace.diff");
  const patchPath = join(options.workspace.artifactsDir, "workspace.patch");

  if (options.workspace.type === "git-worktree") {
    const diff = execFileSync("git", ["-C", options.workspace.path, "diff", "--binary"], {
      encoding: "utf8",
    });
    await writeFile(diffPath, diff, "utf8");
    await writeFile(patchPath, diff, "utf8");
  } else {
    await writeFile(diffPath, "", "utf8");
    await writeFile(patchPath, "", "utf8");
  }

  return { diffPath, patchPath };
}

export async function cleanupExpiredWorkspaces(options: {
  stateDir: string;
  retentionDays: number;
  now: Date;
}): Promise<void> {
  const workspacesRoot = join(options.stateDir, "workspaces");
  const cutoff = options.now.getTime() - options.retentionDays * 24 * 60 * 60 * 1000;
  const entries = await listDirsIfPresent(workspacesRoot);
  await Promise.all(
    entries.map(async (entry) => {
      if (entry.mtimeMs >= cutoff) {
        return;
      }
      const metadataPath = join(entry.path, "workspace.json");
      const metadata = await readMetadataIfPresent(metadataPath);
      if (
        metadata?.type === "git-worktree" &&
        metadata.workspacePath &&
        metadata.sourcePath
      ) {
        execFileSync(
          "git",
          ["-C", metadata.sourcePath, "worktree", "remove", "--force", metadata.workspacePath],
          { stdio: "ignore" },
        );
        if (metadata.tempRoot) {
          await rm(metadata.tempRoot, { recursive: true, force: true });
        }
      } else if (
        metadata?.workspacePath &&
        metadata.workspacePath !== join(entry.path, "workspace")
      ) {
        await rm(metadata.workspacePath, { recursive: true, force: true });
      }
      await rm(entry.path, { recursive: true, force: true });
    }),
  );
}

export async function cleanupExpiredArtifacts(options: {
  stateDir: string;
  retentionDays: number;
  now: Date;
}): Promise<void> {
  const artifactsRoot = join(options.stateDir, "artifacts");
  const cutoff = options.now.getTime() - options.retentionDays * 24 * 60 * 60 * 1000;
  const entries = await listDirsIfPresent(artifactsRoot);
  await Promise.all(
    entries.map(async (entry) => {
      if (entry.mtimeMs < cutoff) {
        await rm(entry.path, { recursive: true, force: true });
      }
    }),
  );
}

class BunFsCopy {
  public static async copy(source: string, destination: string): Promise<void> {
    const { cp } = await import("node:fs/promises");
    await cp(source, destination, { recursive: true });
  }

  public static async listDirs(root: string): Promise<Array<{ path: string; mtimeMs: number }>> {
    const entries = await readdir(root, { withFileTypes: true });
    const directories = entries.filter((entry) => entry.isDirectory());
    return Promise.all(
      directories.map(async (entry) => {
        const path = join(root, entry.name);
        const stats = await stat(path);
        return { path, mtimeMs: stats.mtimeMs };
      }),
    );
  }

  public static async readJson<T>(path: string): Promise<T> {
    return JSON.parse(await readFile(path, "utf8")) as T;
  }
}

function canCreateGitWorktree(path: string): boolean {
  return (
    spawnSync("git", ["-C", path, "rev-parse", "--is-inside-work-tree"], {
      stdio: "ignore",
    }).status === 0 &&
    spawnSync("git", ["-C", path, "rev-parse", "HEAD"], {
      stdio: "ignore",
    }).status === 0
  );
}

function isNestedPath(candidatePath: string, rootPath: string): boolean {
  const normalizedCandidate = candidatePath.endsWith("/")
    ? candidatePath
    : `${candidatePath}/`;
  const normalizedRoot = rootPath.endsWith("/") ? rootPath : `${rootPath}/`;
  return normalizedCandidate.startsWith(normalizedRoot);
}

async function listDirsIfPresent(
  root: string,
): Promise<Array<{ path: string; mtimeMs: number }>> {
  try {
    return await BunFsCopy.listDirs(root);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return [];
    }
    throw error;
  }
}

async function readMetadataIfPresent(
  path: string,
): Promise<{ type?: string; workspacePath?: string; sourcePath?: string; tempRoot?: string } | undefined> {
  try {
    return await BunFsCopy.readJson(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return undefined;
    }
    throw error;
  }
}
