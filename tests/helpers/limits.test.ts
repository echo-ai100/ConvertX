import { describe, expect, test } from "bun:test";
import { exceedsFileCount, hasEnoughDisk, isFileTooLarge } from "../../src/helpers/limits";
import { parsePositiveNumber } from "../../src/helpers/env";

describe("parsePositiveNumber", () => {
  test("NaN string falls back", () => {
    expect(parsePositiveNumber("abc", 42)).toBe(42);
  });
  test("zero falls back", () => {
    expect(parsePositiveNumber("0", 42)).toBe(42);
  });
  test("negative falls back", () => {
    expect(parsePositiveNumber("-5", 42)).toBe(42);
  });
  test("valid positive number is used", () => {
    expect(parsePositiveNumber("15", 42)).toBe(15);
  });
  test("undefined falls back", () => {
    expect(parsePositiveNumber(undefined, 42)).toBe(42);
  });
});

describe("isFileTooLarge", () => {
  test("under the limit is allowed", () => {
    expect(isFileTooLarge(99 * 1024 * 1024, 100)).toBe(false);
  });
  test("exactly at the limit is allowed", () => {
    expect(isFileTooLarge(100 * 1024 * 1024, 100)).toBe(false);
  });
  test("over the limit is rejected", () => {
    expect(isFileTooLarge(100 * 1024 * 1024 + 1, 100)).toBe(true);
  });
});

describe("exceedsFileCount", () => {
  test("at the limit is allowed", () => {
    expect(exceedsFileCount(20, 20)).toBe(false);
  });
  test("over the limit is rejected", () => {
    expect(exceedsFileCount(21, 20)).toBe(true);
  });
});

describe("hasEnoughDisk", () => {
  test("free space above watermark passes", () => {
    expect(hasEnoughDisk(6 * 1024 * 1024 * 1024, 5)).toBe(true);
  });
  test("free space below watermark fails", () => {
    expect(hasEnoughDisk(4 * 1024 * 1024 * 1024, 5)).toBe(false);
  });
});
