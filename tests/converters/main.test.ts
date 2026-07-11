import { describe, expect, test } from "bun:test";
import { isSupportedConversion } from "../../src/converters/main";

describe("isSupportedConversion", () => {
  test("accepts a registered converter with a valid target", () => {
    expect(isSupportedConversion("ffmpeg", "mp4")).toBe(true);
  });
  test("rejects an unknown converter", () => {
    expect(isSupportedConversion("evil", "mp4")).toBe(false);
  });
  test("rejects a target the converter does not produce", () => {
    expect(isSupportedConversion("vips", "mp4")).toBe(false);
  });
  test("rejects argument-injection shaped targets", () => {
    expect(isSupportedConversion("ffmpeg", "-i")).toBe(false);
    expect(isSupportedConversion("ffmpeg", "mp4 -vf foo")).toBe(false);
  });
});
