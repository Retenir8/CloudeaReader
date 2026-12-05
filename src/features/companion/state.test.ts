import { describe, expect, it } from "vitest";
import { transition } from "./state";

describe("companion state", () => {
  it("waits for a first delta and keeps the partial answer state after stopping", () => {
    expect(transition("idle", "delta")).toBe("idle");
    expect(transition("listening", "send")).toBe("thinking");
    expect(transition("thinking", "delta")).toBe("streaming");
    expect(transition("streaming", "cancel")).toBe("completed");
    expect(transition("thinking", "cancel")).toBe("idle");
  });

  it("sleeps only while idle and can resume from a failed response", () => {
    expect(transition("idle", "sleep")).toBe("sleeping");
    expect(transition("sleeping", "wake")).toBe("idle");
    expect(transition("listening", "sleep")).toBe("listening");
    expect(transition("streaming", "error")).toBe("error");
    expect(transition("error", "open")).toBe("listening");
  });
});
