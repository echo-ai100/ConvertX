import { existsSync, readdirSync } from "node:fs";
import { Elysia, t } from "elysia";
import db from "../db/db";
import { getFreeDiskBytes } from "../helpers/diskSpace";
import { MAX_FILE_SIZE_MB, MAX_FILES_PER_JOB, MIN_FREE_DISK_GB, WEBROOT } from "../helpers/env";
import { exceedsFileCount, hasEnoughDisk, isFileTooLarge } from "../helpers/limits";
import { detectLocale, t as translate } from "../locales";
import { uploadsDir } from "../index";
import { userService } from "./user";
import sanitize from "sanitize-filename";

export const upload = new Elysia().use(userService).post(
  "/upload",
  async ({ body, redirect, set, headers, user, cookie: { jobId, locale } }) => {
    if (!jobId?.value) {
      return redirect(`${WEBROOT}/`, 302);
    }

    const existingJob = await db
      .query("SELECT * FROM jobs WHERE id = ? AND user_id = ?")
      .get(jobId.value, user.id);

    if (!existingJob) {
      return redirect(`${WEBROOT}/`, 302);
    }

    const userLocale = detectLocale(headers["accept-language"], locale?.value);
    const userUploadsDir = `${uploadsDir}${user.id}/${jobId.value}/`;
    const files = body?.file ? (Array.isArray(body.file) ? body.file : [body.file]) : [];

    const existingCount = existsSync(userUploadsDir) ? readdirSync(userUploadsDir).length : 0;
    if (exceedsFileCount(existingCount + files.length, MAX_FILES_PER_JOB)) {
      set.status = 413;
      return {
        message: translate("limits.tooManyFiles", userLocale, { max: MAX_FILES_PER_JOB }),
      };
    }

    for (const file of files) {
      if (isFileTooLarge(file.size, MAX_FILE_SIZE_MB)) {
        set.status = 413;
        return {
          message: translate("limits.fileTooLarge", userLocale, {
            name: file.name,
            max: MAX_FILE_SIZE_MB,
          }),
        };
      }
    }

    const freeBytes = await getFreeDiskBytes("./data");
    if (!hasEnoughDisk(freeBytes, MIN_FREE_DISK_GB)) {
      set.status = 507;
      return { message: translate("limits.diskFull", userLocale) };
    }

    for (const file of files) {
      const santizedFileName = sanitize(file.name);
      await Bun.write(`${userUploadsDir}${santizedFileName}`, file);
    }

    return {
      message: "Files uploaded successfully.",
    };
  },
  { body: t.Object({ file: t.Files() }), auth: true },
);
