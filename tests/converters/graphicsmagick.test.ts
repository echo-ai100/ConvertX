import { test, expect } from "bun:test";
import { convert } from "../../src/converters/graphicsmagick";
import { runCommonTests } from "./helpers/commonTests";

runCommonTests(convert);

test("passes resource -limit caps to gm convert", async () => {
  let capturedArgs: string[] = [];
  const mockExecFile = (_cmd, args, callback) => {
    capturedArgs = args;
    callback(null, "", "");
  };
  await convert("/tmp/in.png", "png", "jpeg", "/tmp/out.jpeg", {}, mockExecFile);
  expect(capturedArgs).toContain("-limit");
  expect(capturedArgs).toContain("memory");
  expect(capturedArgs).toContain("map");
  expect(capturedArgs).toContain("disk");
  expect(capturedArgs).toContain("pixels");
});

test.skip("dummy - required to trigger test detection", () => {});
