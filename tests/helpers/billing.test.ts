import { describe, expect, test, beforeAll, afterAll } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { calculateFileCredits, calculateRefundForFailedFiles } from "../../src/helpers/billing";

let dir: string;

beforeAll(async () => {
  dir = (await mkdtemp(join(tmpdir(), "convertx-billing-"))) + "/";
  await writeFile(`${dir}a.png`, Buffer.alloc(2 * 1024 * 1024)); // 2MB 图片
  await writeFile(`${dir}b.mp4`, Buffer.alloc(4 * 1024 * 1024)); // 4MB 视频
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("calculateRefundForFailedFiles", () => {
  test("sums per-file credits for failed files only", () => {
    const expected =
      calculateFileCredits(2 * 1024 * 1024, "png") + calculateFileCredits(4 * 1024 * 1024, "mp4");
    expect(calculateRefundForFailedFiles(["a.png", "b.mp4"], dir, 10_000)).toBe(expected);
  });

  test("is capped at credits actually charged", () => {
    expect(calculateRefundForFailedFiles(["a.png", "b.mp4"], dir, 3)).toBe(3);
  });

  test("missing files contribute zero", () => {
    expect(calculateRefundForFailedFiles(["gone.png"], dir, 100)).toBe(0);
  });
});
