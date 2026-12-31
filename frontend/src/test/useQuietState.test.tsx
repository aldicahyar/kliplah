import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useQuietState } from "../editor/audio/useQuietState";

const QUIET = [{ start: 2, end: 5 }];
const MEASURED = {
  data: { lufs: -20, gain_db: 6, quiet: QUIET },
  isError: false,
  isFetching: false,
  isPlaceholderData: false,
  refetch: vi.fn(),
};

function stateOf(query: Partial<typeof MEASURED> | { data: undefined }, trimPending = false) {
  const { result } = renderHook(() => useQuietState({ ...MEASURED, ...query }, trimPending));
  return [result.current.status, result.current.parts];
}

describe("useQuietState", () => {
  it("gives the measured parts", () => {
    expect(stateOf({})).toEqual(["ready", QUIET]);
  });

  it("does not show the parts from before a trim", () => {
    expect(stateOf({ isPlaceholderData: true, isFetching: true })).toEqual(["loading", []]);
    expect(stateOf({}, true)).toEqual(["loading", []]);
  });

  it("tells a failed check from one that is tried again", () => {
    expect(stateOf({ data: undefined, isError: true })).toEqual(["error", []]);
    expect(stateOf({ data: undefined, isError: true, isFetching: true })).toEqual(["loading", []]);
  });
});
