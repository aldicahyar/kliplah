import { QueryClientContext, useQuery } from "@tanstack/react-query";
import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { NavLink } from "react-router-dom";
import {
  usePauseRenderQueue,
  useRenderQueue,
  useResumeRenderQueue,
  type RenderQueueStatus,
} from "../api/system";
import { StatusNotice } from "./StatusNotice";

export interface SystemHealth {
  ffmpeg: boolean;
  ffmpeg_has_libass: boolean;
  ollama: boolean;
  ollama_model: boolean;
  whisper_model_cached: boolean;
  disk_free_gb: number;
  data_dir: string;
  db: boolean;
}

export type ThemeMode = "dark" | "light";

export const THEME_STORAGE_KEY = "kliplah:theme";

const NAV_ROUTES = [
  { to: "/", label: "Project", end: true },
  { to: "/tinjau", label: "Antrean tinjau", end: false },
  { to: "/siap-render", label: "Siap render", end: false },
  { to: "/selesai", label: "Selesai render", end: false },
  { to: "/ditolak", label: "Ditolak", end: false },
  { to: "/pengaturan", label: "Pengaturan", end: false },
] as const;

export function readStoredTheme(): ThemeMode {
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    return stored === "light" ? "light" : "dark";
  } catch {
    return "dark";
  }
}

export function applyThemeClass(theme: ThemeMode): void {
  const root = document.documentElement;
  root.classList.remove("theme-dark", "theme-light");
  root.classList.add(theme === "light" ? "theme-light" : "theme-dark");
}

function persistTheme(theme: ThemeMode): void {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // Ignore storage errors in restricted environments.
  }
}

export async function fetchSystemHealth(signal?: AbortSignal): Promise<SystemHealth> {
  const response = await fetch("/api/system/health", { signal });
  if (!response.ok) {
    throw new Error(`Health check failed with status ${response.status}`);
  }
  return (await response.json()) as SystemHealth;
}

function getHealthWarnings(health: SystemHealth | null | undefined): string[] {
  if (!health) {
    return [];
  }
  const warnings: string[] = [];
  if (!health.ffmpeg) {
    warnings.push("FFMPEG TIDAK TERSEDIA DI SISTEM");
  } else if (!health.ffmpeg_has_libass) {
    warnings.push("FFMPEG TANPA DUKUNGAN LIBASS UNTUK SUBTITLE");
  }
  if (typeof health.disk_free_gb === "number" && health.disk_free_gb < 2) {
    warnings.push(`RUANG DISK MENIPIS (${health.disk_free_gb.toFixed(1)} GB TERSISA)`);
  }
  return warnings;
}

export interface AppShellProps {
  children: ReactNode;
  summary?: ReactNode;
  sidebarExtra?: ReactNode;
  health?: SystemHealth | null;
}

interface AppShellFrameProps {
  children: ReactNode;
  summary?: ReactNode;
  sidebarExtra?: ReactNode;
  resolvedHealth: SystemHealth | null;
  healthFailed: boolean;
  renderQueue: RenderQueueStatus | null;
  queueActionPending: boolean;
  onPauseQueue?: () => void;
  onResumeQueue?: () => void;
}

interface HealthState {
  health: SystemHealth | null;
  failed: boolean;
}

interface QueueObserverState {
  status: RenderQueueStatus | null;
  pending: boolean;
  pause: () => void;
  resume: () => void;
}

function AppShellFrame({
  children,
  summary,
  sidebarExtra,
  resolvedHealth,
  healthFailed,
  renderQueue,
  queueActionPending,
  onPauseQueue,
  onResumeQueue,
}: AppShellFrameProps) {
  const [theme, setTheme] = useState<ThemeMode>(() => readStoredTheme());

  useLayoutEffect(() => {
    applyThemeClass(theme);
  }, [theme]);

  const handleToggleTheme = () => {
    const next: ThemeMode = theme === "dark" ? "light" : "dark";
    applyThemeClass(next);
    persistTheme(next);
    setTheme(next);
  };

  const warnings = getHealthWarnings(resolvedHealth);
  const themeClass = theme === "light" ? "theme-light" : "theme-dark";

  let systemStatusLabel = "MEMERIKSA STATUS SISTEM";
  if (warnings.length > 0) {
    systemStatusLabel = "SISTEM PERLU PERHATIAN";
  } else if (resolvedHealth) {
    systemStatusLabel = "SISTEM DAN PENYIMPANAN SIAP";
  } else if (healthFailed) {
    systemStatusLabel = "STATUS SISTEM BELUM TERHUBUNG";
  }

  return (
    <div className={`app-canvas ${themeClass}`}>
      <a href="#main-content" className="skip-link">
        Lewati ke konten utama
      </a>

      <div className="newsroom-grid">
        <aside className="olive-rail" aria-label="Kolom redaksi">
          <div className="masthead-block">
            <p className="masthead-title">Kliplah</p>
            <p className="masthead-sub">Meja redaksi pemotongan klip vertikal lokal.</p>
          </div>

          <nav className="rail-nav" aria-label="Navigasi ruang redaksi">
            {NAV_ROUTES.map((route) => (
              <NavLink
                key={route.to}
                to={route.to}
                end={route.end}
                className={({ isActive }) => (isActive ? "rail-link is-active" : "rail-link")}
              >
                {route.label}
              </NavLink>
            ))}
          </nav>

          {summary ? (
            <div className="rail-note">
              <strong>Ringkasan Meja</strong>
              <div>{summary}</div>
            </div>
          ) : null}

          {sidebarExtra ? <div className="rail-filters">{sidebarExtra}</div> : null}

          <div className="rail-footer">
            {renderQueue ? (
              <div className="rail-queue-status">
                <span className="caps">
                  {renderQueue.paused ? "ANTREAN RENDER: DIJEDA" : "ANTREAN RENDER: AKTIF"}
                </span>
                <button
                  type="button"
                  className="rail-link-act"
                  disabled={queueActionPending}
                  onClick={renderQueue.paused ? onResumeQueue : onPauseQueue}
                >
                  {renderQueue.paused ? "Lanjutkan" : "Jeda"}
                </button>
              </div>
            ) : null}

            <div>
              <span className="caps">{systemStatusLabel}</span>
            </div>

            <div className="flex flex-col gap-1">
              <span className="caps" style={{ color: "var(--side-muted)" }}>
                {theme === "dark" ? "Mode Gelap" : "Mode Terang"}
              </span>
              <button
                type="button"
                className="rail-link-act"
                onClick={handleToggleTheme}
              >
                {theme === "dark" ? "Ganti ke Mode Terang" : "Ganti ke Mode Gelap"}
              </button>
            </div>
          </div>
        </aside>

        <main id="main-content" tabIndex={-1} className="reading-sheet">
          {warnings.length > 0 ? (
            <StatusNotice role="alert" title="PERINGATAN SISTEM" items={warnings} />
          ) : null}
          {children}
        </main>
      </div>
    </div>
  );
}

function HealthQueryObserver({ onUpdate }: { onUpdate: (state: HealthState) => void }) {
  const { data, isError } = useQuery({
    queryKey: ["system", "health"],
    queryFn: ({ signal }) => fetchSystemHealth(signal),
    staleTime: 30_000,
    retry: false,
  });

  useEffect(() => {
    onUpdate({ health: data ?? null, failed: isError });
  }, [data, isError, onUpdate]);

  return null;
}

function HealthEffectObserver({ onUpdate }: { onUpdate: (state: HealthState) => void }) {
  useEffect(() => {
    const controller = new AbortController();
    fetchSystemHealth(controller.signal)
      .then((result) => {
        onUpdate({ health: result, failed: false });
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          onUpdate({ health: null, failed: true });
        }
      });
    return () => controller.abort();
  }, [onUpdate]);

  return null;
}

function RenderQueueObserver({ onUpdate }: { onUpdate: (state: QueueObserverState) => void }) {
  const queueQuery = useRenderQueue();
  const pauseMutation = usePauseRenderQueue();
  const resumeMutation = useResumeRenderQueue();

  const pauseMutateRef = useRef(pauseMutation.mutate);
  const resumeMutateRef = useRef(resumeMutation.mutate);
  pauseMutateRef.current = pauseMutation.mutate;
  resumeMutateRef.current = resumeMutation.mutate;

  const handlePause = useCallback(() => {
    pauseMutateRef.current();
  }, []);

  const handleResume = useCallback(() => {
    resumeMutateRef.current();
  }, []);

  useEffect(() => {
    const validStatus =
      queueQuery.data && typeof queueQuery.data.paused === "boolean" ? queueQuery.data : null;
    onUpdate({
      status: validStatus,
      pending: pauseMutation.isPending || resumeMutation.isPending,
      pause: handlePause,
      resume: handleResume,
    });
  }, [
    queueQuery.data,
    pauseMutation.isPending,
    resumeMutation.isPending,
    handlePause,
    handleResume,
    onUpdate,
  ]);

  return null;
}

/** Editorial 60/30/10 layout shell with olive rail, 6 navigation routes, theme toggle, and system health notice. */
export function AppShell(props: AppShellProps) {
  const queryClient = useContext(QueryClientContext);
  const [fetchedState, setFetchedState] = useState<HealthState>({
    health: null,
    failed: false,
  });
  const [queueState, setQueueState] = useState<QueueObserverState>({
    status: null,
    pending: false,
    pause: () => {},
    resume: () => {},
  });

  const handleHealthUpdate = useCallback((next: HealthState) => {
    setFetchedState((prev) =>
      prev.health === next.health && prev.failed === next.failed ? prev : next,
    );
  }, []);

  const handleQueueUpdate = useCallback((next: QueueObserverState) => {
    setQueueState((prev) =>
      prev.status === next.status &&
      prev.pending === next.pending &&
      prev.pause === next.pause &&
      prev.resume === next.resume
        ? prev
        : next,
    );
  }, []);

  const hasExplicitHealth = props.health !== undefined;
  const resolvedHealth = hasExplicitHealth ? (props.health ?? null) : fetchedState.health;
  const healthFailed = hasExplicitHealth ? false : fetchedState.failed;

  return (
    <>
      {!hasExplicitHealth && queryClient ? (
        <HealthQueryObserver onUpdate={handleHealthUpdate} />
      ) : null}
      {!hasExplicitHealth && !queryClient ? (
        <HealthEffectObserver onUpdate={handleHealthUpdate} />
      ) : null}
      {queryClient ? <RenderQueueObserver onUpdate={handleQueueUpdate} /> : null}
      <AppShellFrame
        summary={props.summary}
        sidebarExtra={props.sidebarExtra}
        resolvedHealth={resolvedHealth}
        healthFailed={healthFailed}
        renderQueue={queryClient ? queueState.status : null}
        queueActionPending={queueState.pending}
        onPauseQueue={queueState.pause}
        onResumeQueue={queueState.resume}
      >
        {props.children}
      </AppShellFrame>
    </>
  );
}
