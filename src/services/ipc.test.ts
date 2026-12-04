import { expect, it } from "vitest";
import { errorMessage } from "./ipc";
it("保留原生错误的用户消息", () =>
  expect(errorMessage({ code: "PROBE_FAILED", message: "无法加载" })).toBe(
    "无法加载",
  ));
it("处理字符串异常", () => expect(errorMessage("离线")).toBe("离线"));
