import { describe, expect, it } from "vitest";
import { z } from "zod";
import { runAction, unwrap, UserError } from "@/lib/action-result";

describe("runAction", () => {
  it("wraps a successful result", async () => {
    expect(await runAction(async () => 42)).toEqual({ ok: true, data: 42 });
  });

  it("returns a UserError as a failed result", async () => {
    const result = await runAction(async () => {
      throw new UserError("Webhook not found");
    });
    expect(result).toEqual({ ok: false, error: "Webhook not found" });
  });

  it("returns the first Zod issue as a failed result", async () => {
    const result = await runAction(async () => z.string().min(1, "Name is required").parse(""));
    expect(result).toEqual({ ok: false, error: "Name is required" });
  });

  it("rethrows unexpected errors", async () => {
    await expect(
      runAction(async () => {
        throw new Error("db down");
      }),
    ).rejects.toThrow("db down");
  });
});

describe("unwrap", () => {
  it("returns the data of a successful result", () => {
    expect(unwrap({ ok: true, data: "x" })).toBe("x");
  });

  it("throws the message of a failed result", () => {
    expect(() => unwrap({ ok: false, error: "Nope" })).toThrow("Nope");
  });
});
