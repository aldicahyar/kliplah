import { describe, expect, it } from "vitest";
import wrapCases from "../../../shared/wrap_cases.json";
import { hookMaxWidth, wrapText } from "../lib/wrapText";

describe("lib/wrapText (shared/wrap_cases.json)", () => {
  for (const c of wrapCases) {
    it(c.name, () => {
      const maxW = hookMaxWidth(c.hook_size);
      expect(maxW).toBe(c.expected_max_width);
      expect(wrapText(c.text, maxW)).toBe(c.expected);
    });
  }
});
