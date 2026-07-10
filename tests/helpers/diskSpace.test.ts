import { describe, expect, test } from "bun:test";
import { getFreeDiskBytes } from "../../src/helpers/diskSpace";

describe("getFreeDiskBytes", () => {
  test("multiplies available blocks by block size", async () => {
    const fake = () => Promise.resolve({ bavail: 1000, bsize: 4096 });
    expect(await getFreeDiskBytes("/data", fake)).toBe(4096000);
  });

  test("returns MAX_SAFE_INTEGER when statfs fails", async () => {
    const failing = () => Promise.reject(new Error("not supported"));
    expect(await getFreeDiskBytes("/data", failing)).toBe(Number.MAX_SAFE_INTEGER);
  });

  test("works against the real filesystem", async () => {
    const free = await getFreeDiskBytes(".");
    expect(free).toBeGreaterThan(0);
  });
});
