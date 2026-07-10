import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { reconcileStalePendingJobs } from "../../src/helpers/jobs";

function createTestDb(): Database {
  const database = new Database(":memory:");
  database.exec(`
    CREATE TABLE users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT NOT NULL,
      password TEXT NOT NULL,
      credits INTEGER DEFAULT 0
    );
    CREATE TABLE jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      date_created TEXT NOT NULL,
      status TEXT DEFAULT 'not started',
      num_files INTEGER DEFAULT 0,
      credits_charged INTEGER DEFAULT 0
    );
    CREATE TABLE credit_transactions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      amount INTEGER NOT NULL,
      type TEXT NOT NULL,
      reference_id INTEGER DEFAULT NULL,
      description TEXT DEFAULT NULL,
      date_created TEXT NOT NULL
    );
  `);
  return database;
}

describe("reconcileStalePendingJobs", () => {
  test("billingEnabled=true refunds credits and marks job failed", () => {
    const database = createTestDb();
    database
      .query("INSERT INTO users (id, email, password, credits) VALUES (1, 'a@a.com', 'x', 0)")
      .run();
    database
      .query(
        "INSERT INTO jobs (id, user_id, date_created, status, num_files, credits_charged) VALUES (1, 1, ?, 'pending', 2, 5)",
      )
      .run(new Date().toISOString());

    const count = reconcileStalePendingJobs(database, true);

    expect(count).toBe(1);
    const job = database.query("SELECT status FROM jobs WHERE id = 1").get() as {
      status: string;
    };
    expect(job.status).toBe("failed");
    const user = database.query("SELECT credits FROM users WHERE id = 1").get() as {
      credits: number;
    };
    expect(user.credits).toBe(5);
    const tx = database
      .query("SELECT * FROM credit_transactions WHERE user_id = 1 AND reference_id = 1")
      .get();
    expect(tx).not.toBeNull();
  });

  test("billingEnabled=false marks job failed but refunds nothing", () => {
    const database = createTestDb();
    database
      .query("INSERT INTO users (id, email, password, credits) VALUES (1, 'a@a.com', 'x', 0)")
      .run();
    database
      .query(
        "INSERT INTO jobs (id, user_id, date_created, status, num_files, credits_charged) VALUES (1, 1, ?, 'pending', 2, 5)",
      )
      .run(new Date().toISOString());

    const count = reconcileStalePendingJobs(database, false);

    expect(count).toBe(1);
    const job = database.query("SELECT status FROM jobs WHERE id = 1").get() as {
      status: string;
    };
    expect(job.status).toBe("failed");
    const user = database.query("SELECT credits FROM users WHERE id = 1").get() as {
      credits: number;
    };
    expect(user.credits).toBe(0);
    const tx = database.query("SELECT * FROM credit_transactions WHERE user_id = 1").get();
    expect(tx).toBeNull();
  });

  test("completed and failed jobs are left untouched", () => {
    const database = createTestDb();
    database
      .query("INSERT INTO users (id, email, password, credits) VALUES (1, 'a@a.com', 'x', 0)")
      .run();
    database
      .query(
        "INSERT INTO jobs (id, user_id, date_created, status, num_files, credits_charged) VALUES (1, 1, ?, 'completed', 2, 5)",
      )
      .run(new Date().toISOString());
    database
      .query(
        "INSERT INTO jobs (id, user_id, date_created, status, num_files, credits_charged) VALUES (2, 1, ?, 'failed', 2, 5)",
      )
      .run(new Date().toISOString());

    const count = reconcileStalePendingJobs(database, true);

    expect(count).toBe(0);
    const user = database.query("SELECT credits FROM users WHERE id = 1").get() as {
      credits: number;
    };
    expect(user.credits).toBe(0);
  });
});
