import { CronExpressionParser } from "cron-parser";

export interface ScheduleEvaluationInput {
  schedule: string;
  now: Date;
  lastScheduledFor?: Date;
}

export interface ScheduleEvaluationResult {
  due: boolean;
  scheduledFor?: Date;
  nextDueAt: Date;
}

export function evaluateSchedule(
  input: ScheduleEvaluationInput,
): ScheduleEvaluationResult {
  if (input.lastScheduledFor) {
    const next = CronExpressionParser.parse(input.schedule, {
      currentDate: input.lastScheduledFor,
    }).next();
    const scheduledFor = next.toDate();
    const due = scheduledFor.getTime() <= input.now.getTime();
    const nextDueAt = due
      ? CronExpressionParser.parse(input.schedule, {
          currentDate: scheduledFor,
        })
          .next()
          .toDate()
      : scheduledFor;
    return { due, scheduledFor: due ? scheduledFor : undefined, nextDueAt };
  }

  const previous = CronExpressionParser.parse(input.schedule, {
    currentDate: input.now,
  })
    .prev()
    .toDate();
  const nextDueAt = CronExpressionParser.parse(input.schedule, {
    currentDate: previous,
  })
    .next()
    .toDate();

  return {
    due: previous.getTime() <= input.now.getTime(),
    scheduledFor: previous,
    nextDueAt,
  };
}
