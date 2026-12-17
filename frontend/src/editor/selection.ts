export type Selection =
  | { kind: "overlay"; id: string }
  | { kind: "hook" }
  | { kind: "line"; id: number }
  | { kind: "part"; index: number }
  | { kind: "effect"; id: string }
  | { kind: "transition"; index: number }
  | { kind: "logo" }
  | { kind: "video" }
  | null;
