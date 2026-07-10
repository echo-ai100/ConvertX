import { execFile as execFileOriginal } from "node:child_process";
import { CONVERSION_TIMEOUT_MINUTES } from "../helpers/env";
import type { ExecFileFn } from "./types";

export function makeExecFileWithTimeout(timeoutMs: number): ExecFileFn {
  return (cmd, args, callback, options) => {
    // detached: 让子进程成为独立进程组组长,超时可用 -pid 杀掉整棵进程树
    // (detached isn't part of Node's ExecFileOptions typings, but execFile forwards
    // it to the underlying spawn() call, so it works at runtime.)
    const mergedOptions = { ...(options ?? {}), detached: true };
    const child = execFileOriginal(
      cmd,
      args,
      mergedOptions,
      (error: Error | null, stdout: string | Buffer, stderr: string | Buffer) =>
        callback(error, String(stdout), String(stderr)),
    );
    const timer = setTimeout(() => {
      if (child.pid !== undefined) {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {
          child.kill("SIGKILL");
        }
      }
    }, timeoutMs);
    child.once("exit", () => clearTimeout(timer));
  };
}

export const execFileWithTimeout: ExecFileFn = makeExecFileWithTimeout(
  CONVERSION_TIMEOUT_MINUTES * 60 * 1000,
);
