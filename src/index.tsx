import { rmSync } from "node:fs";
import { resolve } from "node:path";
import { html } from "@elysiajs/html";
import { staticPlugin } from "@elysiajs/static";
import { Elysia } from "elysia";
import "./helpers/printVersions";
import db from "./db/db";
import { assertProductionConfig } from "./helpers/validateConfig";
import { Jobs } from "./db/types";
import {
  AUTO_DELETE_EVERY_N_HOURS,
  MAX_FILE_SIZE_MB,
  PAYMENT_PROVIDER,
  WEBROOT,
} from "./helpers/env";
import { reconcileStalePendingJobs } from "./helpers/jobs";
import { getGateway } from "./payment";
import { reconcilePendingOrders } from "./payment/reconcile";
import { chooseConverter } from "./pages/chooseConverter";
import { convert } from "./pages/convert";
import { deleteFile } from "./pages/deleteFile";
import { deleteJob } from "./pages/deleteJob";
import { download } from "./pages/download";
import { history } from "./pages/history";
import { listConverters } from "./pages/listConverters";
import { results } from "./pages/results";
import { root } from "./pages/root";
import { upload } from "./pages/upload";
import { user } from "./pages/user";
import { healthcheck } from "./pages/healthcheck";
import { locale } from "./pages/locale";
import { emailVerification } from "./pages/emailVerification";
import { credits } from "./pages/credits";
import { recharge } from "./pages/recharge";
import { paymentNotify } from "./pages/paymentNotify";
import { checkIn } from "./pages/checkIn";
import { referral } from "./pages/referral";
import { admin } from "./pages/admin";

export const uploadsDir = `${resolve("./data/uploads")}/`;
export const outputDir = `${resolve("./data/output")}/`;

// Fix for Elysia issue with Bun, (see https://github.com/oven-sh/bun/issues/12161)
process.getBuiltinModule = require;

const app = new Elysia({
  serve: {
    maxRequestBodySize: Number.MAX_SAFE_INTEGER,
  },
  prefix: WEBROOT,
})
  .use(html())
  .use(
    staticPlugin({
      assets: "public",
      prefix: "",
    }),
  )
  .use(user)
  .use(root)
  .use(upload)
  .use(history)
  .use(convert)
  .use(download)
  .use(deleteJob)
  .use(results)
  .use(deleteFile)
  .use(listConverters)
  .use(chooseConverter)
  .use(healthcheck)
  .use(locale)
  .use(emailVerification)
  .use(credits)
  .use(recharge)
  .use(paymentNotify)
  .use(checkIn)
  .use(referral)
  .use(admin)
  .onError(({ error }) => {
    console.error(error);
  });

if (process.env.NODE_ENV !== "production") {
  await import("./helpers/tailwind").then(async ({ generateTailwind }) => {
    const result = await generateTailwind();

    app.get("/generated.css", ({ set }) => {
      set.headers["content-type"] = "text/css";
      return result;
    });
  });
}

assertProductionConfig();

app.listen({
  port: Number(process.env.PORT) || 3000,
  maxRequestBodySize: (MAX_FILE_SIZE_MB + 10) * 1024 * 1024,
});

console.log(`🦊 Elysia is running at http://${app.server?.hostname}:${app.server?.port}${WEBROOT}`);

// Fail out jobs stranded in 'pending' by an unclean restart and refund any
// credits already charged for them.
reconcileStalePendingJobs();

const clearJobs = () => {
  const jobs = db
    .query("SELECT * FROM jobs WHERE date_created < ?")
    .as(Jobs)
    .all(new Date(Date.now() - AUTO_DELETE_EVERY_N_HOURS * 60 * 60 * 1000).toISOString());

  for (const job of jobs) {
    // delete the directories
    rmSync(`${outputDir}${job.user_id}/${job.id}`, {
      recursive: true,
      force: true,
    });
    rmSync(`${uploadsDir}${job.user_id}/${job.id}`, {
      recursive: true,
      force: true,
    });

    // delete the job
    db.query("DELETE FROM file_names WHERE job_id = ?").run(job.id);
    db.query("DELETE FROM jobs WHERE id = ?").run(job.id);
  }

  setTimeout(clearJobs, AUTO_DELETE_EVERY_N_HOURS * 60 * 60 * 1000);
};

if (AUTO_DELETE_EVERY_N_HOURS > 0) {
  clearJobs();
}

// Clear expired verification codes every hour
const clearExpiredCodes = () => {
  db.query("DELETE FROM email_verification_codes WHERE expires_at < ?").run(
    new Date().toISOString(),
  );
  db.query("DELETE FROM pending_registrations WHERE expires_at < ?").run(new Date().toISOString());
  setTimeout(clearExpiredCodes, 60 * 60 * 1000);
};
clearExpiredCodes();

// Reconcile orders stuck in 'pending' (e.g. a dropped/never-sent gateway
// notification) every 2 minutes: fulfills ones the gateway confirms as paid,
// expires ones the gateway reports closed or that have been pending too
// long. Only runs against a real gateway, so it's disabled unless a live
// payment provider is configured.
if (PAYMENT_PROVIDER === "live") {
  setInterval(
    () => {
      reconcilePendingOrders(db, getGateway).catch((e) => {
        console.error("reconcilePendingOrders failed:", e);
      });
    },
    2 * 60 * 1000,
  );
}
