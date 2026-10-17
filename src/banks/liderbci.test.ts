import { describe, expect, it } from "vitest";
import { parseLiderBciAmount } from "./liderbci.js";
describe("parseLiderBciAmount", () => {
  it("parses Chilean peso amounts", () => expect(parseLiderBciAmount("$ 12.990")).toBe(12990));
  it("preserves an explicit negative sign", () => expect(parseLiderBciAmount("-$ 4.500")).toBe(-4500));
  it("ignores values without an amount", () => expect(parseLiderBciAmount("sin movimientos")).toBeNull());
});
