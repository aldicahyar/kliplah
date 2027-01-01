export type Selection =
  | { kind: "overlay"; id: string }
  | { kind: "hook" }
  | { kind: "line"; id: number }
  | { kind: "part"; index: number }
  | { kind: "effect"; id: string }
  | { kind: "transition"; index: number }
  | { kind: "sfx"; id: string }
  | { kind: "music" }
  | { kind: "logo" }
  | { kind: "source" }
  | { kind: "nameLabel" }
  | { kind: "video" }
  | null;
