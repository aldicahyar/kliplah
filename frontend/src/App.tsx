import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { AppShellLayout } from "./components/AppShell";
import { NoticeProvider } from "./components/notice/NoticeProvider";
import { VersionDeleteProvider } from "./components/clipGroup/VersionDeleteProvider";
import { ProjectsPage } from "./pages/ProjectsPage";
import { ClipEditPage } from "./pages/ClipEditPage";
import { ReadyRenderPage } from "./pages/ReadyRenderPage";
import { RejectedPage } from "./pages/RejectedPage";
import { RenderedPage } from "./pages/RenderedPage";
import { ReviewQueuePage } from "./pages/ReviewQueuePage";
import { StoragePage } from "./pages/StoragePage";
import { SettingsPage } from "./pages/SettingsPage";

export function createAppQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: 1,
        refetchOnWindowFocus: false,
      },
    },
  });
}

const defaultQueryClient = createAppQueryClient();

export function AppRoutes() {
  return (
    <Routes>
      <Route path="/siap-render/:clipId/sunting" element={<ClipEditPage />} />
      <Route element={<AppShellLayout />}>
        <Route path="/" element={<ProjectsPage />} />
        <Route path="/tinjau" element={<ReviewQueuePage />} />
        <Route path="/siap-render" element={<ReadyRenderPage />} />
        <Route path="/selesai" element={<RenderedPage />} />
        <Route path="/ditolak" element={<RejectedPage />} />
        <Route path="/pengaturan" element={<SettingsPage />} />
        <Route path="/penyimpanan" element={<StoragePage />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

export function App() {
  return (
    <QueryClientProvider client={defaultQueryClient}>
      <NoticeProvider>
        <VersionDeleteProvider>
          <BrowserRouter>
            <AppRoutes />
          </BrowserRouter>
        </VersionDeleteProvider>
      </NoticeProvider>
    </QueryClientProvider>
  );
}

export default App;
