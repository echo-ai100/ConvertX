import { describe, expect, test } from "bun:test";
import { makeExecFileWithTimeout } from "../../src/converters/execFile";

describe("makeExecFileWithTimeout", () => {
  test("passes through a fast successful command", async () => {
    const execFile = makeExecFileWithTimeout(5_000);
    const result = await new Promise<{ err: Error | null; stdout: string }>((resolve) => {
      execFile("echo", ["hello"], (err, stdout) => resolve({ err, stdout }));
    });
    expect(result.err).toBeNull();
    expect(result.stdout.trim()).toBe("hello");
  });

  test("kills a command that exceeds the timeout", async () => {
    const execFile = makeExecFileWithTimeout(200);
    const start = Date.now();
    const err = await new Promise<Error | null>((resolve) => {
      execFile("sleep", ["10"], (e) => resolve(e));
    });
    expect(err).not.toBeNull();
    expect(Date.now() - start).toBeLessThan(5_000);
  });
});
