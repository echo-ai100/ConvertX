import type { Database } from "bun:sqlite";
import db from "../db/db";
import { BILLING_ENABLED } from "./env";
import { refundCredits } from "./billing";

export type DraftJobLike = {
  num_files?: number | null;
  status?: string | null;
};

export const COUNTABLE_CONVERSION_JOB_SQL = "num_files > 0";

export function isReusableDraftJob(job: DraftJobLike | null | undefined): boolean {
  return job?.num_files === 0 && (job.status === null || job.status === "not started");
}

export function shouldCountJobInAdminStats(job: DraftJobLike | null | undefined): boolean {
  return (job?.num_files ?? 0) > 0;
}

type StalePendingJob = {
  id: number;
  user_id: number;
  credits_charged: number | null;
};

/**
 * Jobs left in status='pending' after an unclean server restart never get
 * picked up again. With per-user concurrency caps this locks the user out
 * of starting new jobs, and any credits already charged are never refunded.
 * Call this once at startup to fail out stranded jobs and refund credits.
 */
export function reconcileStalePendingJobs(
  database: Database = db,
  billingEnabled: boolean = BILLING_ENABLED,
): number {
  const stalePendingJobs = database
    .query("SELECT id, user_id, credits_charged FROM jobs WHERE status = 'pending'")
    .all() as StalePendingJob[];

  for (const job of stalePendingJobs) {
    if (billingEnabled && (job.credits_charged ?? 0) > 0) {
      refundCredits(job.user_id, job.credits_charged ?? 0, job.id, database);
    }
    database.query("UPDATE jobs SET status = 'failed' WHERE id = ?").run(job.id);
  }

  if (stalePendingJobs.length > 0) {
    console.log(`Reconciled ${stalePendingJobs.length} stranded pending job(s) at startup.`);
  }

  return stalePendingJobs.length;
}
