export interface SoundInfo {
  key: string;
  source: "builtin" | "asset";
  id: string;
  kind: "music" | "sfx";
  name: string;
  duration: number;
  url: string;
  hidden: boolean;
}

export interface SoundCatalog {
  status: "loading" | "error" | "ready";
  list: SoundInfo[];
  find: (key: string) => SoundInfo | null;
  retry: () => void;
}
