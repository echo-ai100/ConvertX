import { test, expect } from "bun:test";
import { convert } from "../../src/converters/xelatex";
import { runCommonTests } from "./helpers/commonTests";

runCommonTests(convert);

test("passes -no-shell-escape to latexmk", async () => {
  let capturedArgs: string[] = [];
  const mockExecFile = (_cmd, args, callback) => {
    capturedArgs = args;
    callback(null, "", "");
  };
  await convert("/tmp/in.tex", "tex", "pdf", "/tmp/out.pdf", {}, mockExecFile);
  expect(capturedArgs).toContain("-no-shell-escape");
});

test.skip("dummy - required to trigger test detection", () => {});
