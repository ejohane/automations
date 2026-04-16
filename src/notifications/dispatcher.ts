import { randomUUID } from "node:crypto";

import type { NotificationConfig, RunStatus } from "../types/config.js";
import { runShellCommand } from "../utils/process.js";
import type { StateStore } from "../state/store.js";

export async function dispatchNotifications(options: {
  notifications: NotificationConfig[];
  runId: string;
  jobId: string;
  status: RunStatus;
  summary: string;
  summaryArtifactPath: string;
  workspacePath: string;
  store: StateStore;
  now: Date;
}): Promise<void> {
  const payload = {
    runId: options.runId,
    jobId: options.jobId,
    status: options.status,
    summary: options.summary,
    summaryArtifactPath: options.summaryArtifactPath,
    workspacePath: options.workspacePath,
    createdAt: options.now.toISOString(),
  };

  for (const notification of options.notifications) {
    if (notification.type === "local-summary") {
      options.store.insertNotification({
        id: randomUUID(),
        runId: options.runId,
        sink: "local-summary",
        status: "success",
        payloadJson: JSON.stringify(payload),
        createdAt: options.now,
      });
      continue;
    }

    if (notification.type === "webhook") {
      const url = process.env[notification.urlEnv];
      if (!url) {
        throw new Error(
          `Notification webhook variable ${notification.urlEnv} is not set`,
        );
      }
      const response = await fetch(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...notification.headers,
        },
        body: JSON.stringify(payload),
      });
      if (!response.ok) {
        throw new Error(`Webhook notification failed with status ${response.status}`);
      }
      options.store.insertNotification({
        id: randomUUID(),
        runId: options.runId,
        sink: "webhook",
        status: "success",
        payloadJson: JSON.stringify(payload),
        createdAt: options.now,
      });
      continue;
    }

    const logPath = `${options.summaryArtifactPath}.notification.log`;
    const result = await runShellCommand({
      command: notification.command,
      cwd: options.workspacePath,
      timeoutMs: notification.timeoutMs,
      logPath,
      env: {
        RUN_ID: options.runId,
        JOB_ID: options.jobId,
        RUN_STATUS: options.status,
        SUMMARY_ARTIFACT_PATH: options.summaryArtifactPath,
      },
    });
    options.store.insertNotification({
      id: randomUUID(),
      runId: options.runId,
      sink: "script",
      status: result.exitCode === 0 ? "success" : "failed",
      payloadJson: JSON.stringify(payload),
      createdAt: options.now,
      errorMessage: result.exitCode === 0 ? undefined : `exit=${result.exitCode}`,
    });
    if (result.exitCode !== 0) {
      throw new Error(`Script notification failed with exit code ${result.exitCode}`);
    }
  }
}
