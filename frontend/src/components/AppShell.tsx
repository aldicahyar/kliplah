import { QueryClientContext, useQuery } from "@tanstack/react-query";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { ActivityObserver } from "./ActivityObserver";
import { SearchMorph } from "./SearchMorph";
import {
  usePauseRenderQueue,
  useRenderQueue,
  useResumeRenderQueue,
  type RenderQueueStatus,
} from "../api/system";
import { StatusNotice } from "./StatusNotice";
import { StorageAlert } from "./StorageAlert";

export interface SystemHealth {
  ffmpeg: boolean;
  ffmpeg_has_libass: boolean;
  ollama: boolean;
  ollama_model: boolean;
  whisper_model?: string;
  whisper_model_cached: boolean;
  disk_free_gb: number;
  ram_free_gb?: number | null;
  ram_required_gb?: number | null;
  ram_warning?: string | null;
  data_dir: string;
  db: boolean;
}

export type ThemeMode = "dark" | "light";

export const THEME_STORAGE_KEY = "kliplah:theme";
export const SIDEBAR_STORAGE_KEY = "kliplah:sidebar-collapsed";

export const NAV_ROUTES = [
  { to: "/", label: "Project", end: true },
  { to: "/tinjau", label: "Antrean tinjau", end: false },
  { to: "/siap-render", label: "Siap render", end: false },
  { to: "/selesai", label: "Selesai render", end: false },
  { to: "/ditolak", label: "Ditolak", end: false },
  { to: "/pengaturan", label: "Pengaturan", end: false },
] as const;

export function readInitialSidebarCollapsed(): boolean {
  try {
    const stored = window.localStorage.getItem(SIDEBAR_STORAGE_KEY);
    if (stored === "1") return true;
    if (stored === "0") return false;
  } catch {
    // ignore storage errors in restricted environments
  }
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    return window.matchMedia("(max-width: 900px)").matches;
  }
  return false;
}

function HamburgerBars() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <line x1="2" y1="4" x2="14" y2="4" stroke="currentColor" strokeWidth="1.75" />
      <line x1="2" y1="8" x2="14" y2="8" stroke="currentColor" strokeWidth="1.75" />
      <line x1="2" y1="12" x2="14" y2="12" stroke="currentColor" strokeWidth="1.75" />
    </svg>
  );
}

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
  if (health.ram_warning) {
    warnings.push(health.ram_warning);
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

interface AppShellSlots {
  summary?: ReactNode;
  sidebarExtra?: ReactNode;
}

class AppShellSlotStore {
  private slots: AppShellSlots = {};
  private listeners = new Set<() => void>();

  getSlots(): AppShellSlots {
    return this.slots;
  }

  setSlots(next: AppShellSlots): void {
    this.slots = next;
    for (const listener of this.listeners) {
      listener();
    }
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}

const AppShellSlotContext = createContext<AppShellSlotStore | null>(null);

function useSlotValue(store: AppShellSlotStore | null): AppShellSlots {
  const [slots, setSlots] = useState<AppShellSlots>(() => store?.getSlots() ?? {});
  useEffect(() => {
    if (!store) return;
    setSlots(store.getSlots());
    return store.subscribe(() => {
      setSlots(store.getSlots());
    });
  }, [store]);
  return slots;
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

function AppShellFrame({
  children,
  summary,
  sidebarExtra,
  slotStore,
  resolvedHealth,
  healthFailed,
  renderQueue,
  queueActionPending,
  onPauseQueue,
  onResumeQueue,
  storageAlert,
}: AppShellFrameProps & { slotStore?: AppShellSlotStore | null; storageAlert?: ReactNode }) {
  const navigate = useNavigate();
  const location = useLocation();
  const slotValues = useSlotValue(slotStore ?? null);
  const effectiveSummary = slotStore ? slotValues.summary : summary;
  const effectiveSidebarExtra = slotStore ? slotValues.sidebarExtra : sidebarExtra;

  const [theme, setTheme] = useState<ThemeMode>(() => readStoredTheme());
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() =>
    readInitialSidebarCollapsed(),
  );
  const [filterBarOpen, setFilterBarOpen] = useState(false);
  const [routeAnnouncement, setRouteAnnouncement] = useState("");
  const collapseButtonRef = useRef<HTMLButtonElement | null>(null);
  const reopenButtonRef = useRef<HTMLButtonElement | null>(null);
  const mainRef = useRef<HTMLElement | null>(null);
  const prevPathnameRef = useRef(location.pathname);
  const pendingViewTransitionRef = useRef<{ resolve: () => void; timer: number } | null>(null);

  useLayoutEffect(() => {
    applyThemeClass(theme);
  }, [theme]);

  useLayoutEffect(() => {
    const pending = pendingViewTransitionRef.current;
    if (pending) {
      pendingViewTransitionRef.current = null;
      window.clearTimeout(pending.timer);
      pending.resolve();
    }
  }, [location.pathname, location.search]);

  useEffect(() => {
    if (location.pathname === prevPathnameRef.current) {
      return;
    }
    prevPathnameRef.current = location.pathname;
    setFilterBarOpen(false);

    const rafId = window.requestAnimationFrame(() => {
      const h1 = mainRef.current?.querySelector("h1");
      if (h1 instanceof HTMLElement) {
        if (!h1.hasAttribute("tabindex")) {
          h1.setAttribute("tabindex", "-1");
        }
        h1.focus({ preventScroll: true });
        const titleText = h1.textContent?.trim();
        if (titleText) {
          setRouteAnnouncement(`Halaman ${titleText}`);
        }
      } else {
        mainRef.current?.focus({ preventScroll: true });
      }
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [location.pathname]);

  const handleToggleTheme = () => {
    const next: ThemeMode = theme === "dark" ? "light" : "dark";
    applyThemeClass(next);
    persistTheme(next);
    setTheme(next);
  };

  const handleToggleSidebar = () => {
    const next = !sidebarCollapsed;
    setSidebarCollapsed(next);
    try {
      window.localStorage.setItem(SIDEBAR_STORAGE_KEY, next ? "1" : "0");
    } catch {
      // ignore storage failure in sandboxed browser contexts
    }
    window.requestAnimationFrame(() => {
      if (next) {
        reopenButtonRef.current?.focus();
      } else {
        collapseButtonRef.current?.focus();
      }
    });
  };

  const navigateWithTransition = useCallback(
    (to: string) => {
      if (`${location.pathname}${location.search}` === to) {
        return;
      }
      const docWithTransition = document as Document & {
        startViewTransition?: (cb: () => Promise<void> | void) => unknown;
      };
      if (!prefersReducedMotion() && typeof docWithTransition.startViewTransition === "function") {
        docWithTransition.startViewTransition(
          () =>
            new Promise<void>((resolve) => {
              if (pendingViewTransitionRef.current) {
                window.clearTimeout(pendingViewTransitionRef.current.timer);
                pendingViewTransitionRef.current.resolve();
              }
              const timer = window.setTimeout(() => {
                if (pendingViewTransitionRef.current?.resolve === resolve) {
                  pendingViewTransitionRef.current = null;
                  resolve();
                }
              }, 350);
              pendingViewTransitionRef.current = { resolve, timer };
              navigate(to);
            }),
        );
        return;
      }
      navigate(to);
    },
    [location.pathname, location.search, navigate],
  );

  const handleNavClick = (event: ReactMouseEvent<HTMLAnchorElement>, to: string) => {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }
    event.preventDefault();
    navigateWithTransition(to);
  };

  const warnings = getHealthWarnings(resolvedHealth);
  const themeClass = theme === "light" ? "theme-light" : "theme-dark";
  const themeToggleLabel = theme === "dark" ? "Ganti ke Mode Terang" : "Ganti ke Mode Gelap";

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
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {routeAnnouncement}
      </div>

      <div className={`newsroom-grid${sidebarCollapsed ? " is-sidebar-collapsed" : ""}`}>
        <aside
          id="editorial-sidebar"
          className="olive-rail"
          aria-label="Kolom redaksi"
          hidden={sidebarCollapsed}
        >
          <div className="masthead-block">
            <div className="masthead-top-row">
              <p className="masthead-title">Kliplah</p>
              <button
                ref={collapseButtonRef}
                type="button"
                className="sidebar-toggle-btn"
                aria-label="Sembunyikan menu samping"
                aria-expanded={!sidebarCollapsed}
                aria-controls="editorial-sidebar"
                onClick={handleToggleSidebar}
              >
                <HamburgerBars />
              </button>
            </div>
            <p className="masthead-sub">Meja redaksi pemotongan klip vertikal lokal.</p>
          </div>

          {!sidebarCollapsed ? (
            <SearchMorph
              variant="rail"
              routes={NAV_ROUTES}
              onNavigate={navigateWithTransition}
            />
          ) : null}

          <nav className="rail-nav" aria-label="Navigasi ruang redaksi">
            {NAV_ROUTES.map((route) => (
              <NavLink
                key={route.to}
                to={route.to}
                end={route.end}
                onClick={(event) => handleNavClick(event, route.to)}
                className={({ isActive }) => (isActive ? "rail-link is-active" : "rail-link")}
              >
                {route.label}
              </NavLink>
            ))}
          </nav>

          {effectiveSummary ? (
            <div className="rail-note">
              <strong>Ringkasan Meja</strong>
              <div>{effectiveSummary}</div>
            </div>
          ) : null}

          {storageAlert}

          {!sidebarCollapsed && effectiveSidebarExtra ? (
            <div className="rail-filters">{effectiveSidebarExtra}</div>
          ) : null}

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

            {resolvedHealth?.whisper_model ? (
              <div>
                <span className="caps" style={{ color: "var(--side-muted)" }}>
                  Model transkrip: {resolvedHealth.whisper_model}
                </span>
              </div>
            ) : null}

            <div className="flex flex-col gap-1">
              <span className="caps" style={{ color: "var(--side-muted)" }}>
                {theme === "dark" ? "Mode Gelap" : "Mode Terang"}
              </span>
              <button
                type="button"
                className="rail-link-act"
                onClick={handleToggleTheme}
              >
                {themeToggleLabel}
              </button>
            </div>
          </div>
        </aside>

        <main ref={mainRef} id="main-content" tabIndex={-1} className="reading-sheet">
          <div className="reading-sheet-inner">
            {sidebarCollapsed ? (
            <div className="main-utility-bar">
              <div className="main-utility-left">
                <button
                  ref={reopenButtonRef}
                  type="button"
                  className="sidebar-reopen-btn"
                  aria-label="Tampilkan menu samping"
                  aria-expanded={false}
                  aria-controls="editorial-sidebar"
                  onClick={handleToggleSidebar}
                >
                  <HamburgerBars />
                  <span className="caps">Menu</span>
                </button>
                <SearchMorph
                  variant="utility"
                  routes={NAV_ROUTES}
                  onNavigate={navigateWithTransition}
                />
              </div>
              <div className="main-utility-actions">
                {renderQueue ? (
                  <button
                    type="button"
                    className="btn-outline utility-action-btn"
                    disabled={queueActionPending}
                    aria-label={renderQueue.paused ? "Lanjutkan antrean render" : "Jeda antrean render"}
                    onClick={renderQueue.paused ? onResumeQueue : onPauseQueue}
                  >
                    {renderQueue.paused ? "Lanjutkan antrean" : "Jeda antrean"}
                  </button>
                ) : null}
                <button
                  type="button"
                  className="btn-outline utility-action-btn"
                  onClick={handleToggleTheme}
                >
                  {themeToggleLabel}
                </button>
              </div>
            </div>
          ) : null}
          {sidebarCollapsed && effectiveSidebarExtra ? (
            <div className="page-filter-bar">
              <button
                type="button"
                className="btn-outline page-filter-toggle"
                aria-expanded={filterBarOpen}
                onClick={() => setFilterBarOpen((open) => !open)}
              >
                {filterBarOpen ? "Tutup saring" : "Saring"}
              </button>
              {filterBarOpen ? <div className="page-filter-body">{effectiveSidebarExtra}</div> : null}
            </div>
          ) : null}
          {warnings.length > 0 ? (
            <StatusNotice role="alert" title="PERINGATAN SISTEM" items={warnings} />
          ) : null}
          {children}
          </div>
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

/** Single persistent layout route wrapper keeping the sidebar mounted across page transitions. */
export function AppShellLayout() {
  const slotStore = useMemo(() => new AppShellSlotStore(), []);
  return (
    <AppShellSlotContext.Provider value={slotStore}>
      <AppShellRoot slotStore={slotStore}>
        <Outlet />
      </AppShellRoot>
    </AppShellSlotContext.Provider>
  );
}

/** Editorial 60/30/10 layout shell with olive rail, 6 navigation routes, theme toggle, and system health notice. */
export function AppShell(props: AppShellProps) {
  const slotStore = useContext(AppShellSlotContext);

  useLayoutEffect(() => {
    if (!slotStore) return;
    slotStore.setSlots({
      summary: props.summary,
      sidebarExtra: props.sidebarExtra,
    });
  }, [slotStore, props.summary, props.sidebarExtra]);

  useEffect(() => {
    if (!slotStore) return;
    return () => {
      slotStore.setSlots({});
    };
  }, [slotStore]);

  if (slotStore) {
    return <>{props.children}</>;
  }

  return (
    <AppShellRoot
      summary={props.summary}
      sidebarExtra={props.sidebarExtra}
      health={props.health}
    >
      {props.children}
    </AppShellRoot>
  );
}

function AppShellRoot(
  props: Omit<AppShellProps, "children"> & { children: ReactNode; slotStore?: AppShellSlotStore | null },
) {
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
      {queryClient ? <ActivityObserver /> : null}
      <AppShellFrame
        summary={props.summary}
        sidebarExtra={props.sidebarExtra}
        slotStore={props.slotStore}
        resolvedHealth={resolvedHealth}
        healthFailed={healthFailed}
        renderQueue={queryClient ? queueState.status : null}
        queueActionPending={queueState.pending}
        onPauseQueue={queueState.pause}
        onResumeQueue={queueState.resume}
        storageAlert={queryClient ? <StorageAlert className="storage-alert--rail" /> : null}
      >
        {props.children}
      </AppShellFrame>
    </>
  );
}
