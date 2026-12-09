import { useSearchParams } from "react-router-dom";
import { ApiError } from "../api/client";
import { useProjects, type ProjectSummary } from "../api/projects";
import { AppShell } from "../components/AppShell";
import { LoadingRule } from "../components/LoadingRule";
import { ProjectForm } from "../components/ProjectForm";
import { ProjectRow } from "../components/ProjectRow";
import { StatusNotice } from "../components/StatusNotice";
import { StorageAlert } from "../components/StorageAlert";
import { useHighlightScroll } from "../lib/useHighlightScroll";

function buildSummaryProse(
  projects: ProjectSummary[] | undefined,
  isLoading: boolean,
  isError: boolean,
): string {
  if (isLoading) {
    return "Memeriksa antrean project di meja redaksi.";
  }
  if (isError) {
    return "Daftar project belum dapat dimuat dari server.";
  }
  if (!projects || projects.length === 0) {
    return "Belum ada project yang tercatat.";
  }

  const counts = {
    processing: 0,
    queued: 0,
    awaiting_moments: 0,
    ready: 0,
    failed: 0,
  };

  for (const project of projects) {
    if (project.status in counts) {
      counts[project.status as keyof typeof counts] += 1;
    }
  }

  const parts: string[] = [];
  if (counts.processing > 0) {
    parts.push(`${counts.processing} sedang diproses`);
  }
  if (counts.queued > 0) {
    parts.push(`${counts.queued} dalam antrean`);
  }
  if (counts.awaiting_moments > 0) {
    parts.push(`${counts.awaiting_moments} menunggu momen`);
  }
  if (counts.ready > 0) {
    parts.push(`${counts.ready} siap`);
  }
  if (counts.failed > 0) {
    parts.push(`${counts.failed} gagal`);
  }

  if (parts.length === 0) {
    return `Tercatat ${projects.length} project.`;
  }
  return `Tercatat ${projects.length} project: ${parts.join(", ")}.`;
}

/** Main `/` page listing parallel 7-stage projects with 2-second polling and conditional Claude manual workflow. */
export function ProjectsPage() {
  const [searchParams] = useSearchParams();
  const highlightId = searchParams.get("highlight");
  const { data: projects, isLoading, isError, error, refetch } = useProjects();

  useHighlightScroll("project", highlightId, projects);

  const summaryProse = buildSummaryProse(projects, isLoading, isError);

  return (
    <AppShell summary={summaryProse}>
      <header className="section-head">
        <div>
          <h1>Project</h1>
          <p className="section-deck">
            Beberapa project dapat berjalan atau mengantre bersamaan; worker memproses satu job pada satu waktu.
          </p>
        </div>
        <span className="caps">PEKERJAAN BERJALAN</span>
      </header>

      <StorageAlert />

      {isLoading ? (
        <LoadingRule label="Memuat daftar project" />
      ) : isError ? (
        <StatusNotice
          role="alert"
          title="GAGAL MEMUAT PROJECT"
          message={
            error instanceof ApiError
              ? error.message
              : "Terjadi kesalahan saat memuat daftar project."
          }
          action={
            <button type="button" className="link-act" onClick={() => void refetch()}>
              Muat ulang
            </button>
          }
        />
      ) : !projects || projects.length === 0 ? (
        <p className="standfirst">
          Belum ada project. Mulai project baru dari link YouTube atau file video lokal.
        </p>
      ) : (
        <section aria-label="Daftar project">
          {projects.map((project) => (
            <ProjectRow
              key={project.id}
              project={project}
              highlighted={highlightId === project.id}
            />
          ))}
        </section>
      )}

      <section className="new-project-slot" aria-labelledby="new-project-heading">
        <header className="section-head">
          <h2 id="new-project-heading">Project baru</h2>
          <span className="caps">SUMBER BARU</span>
        </header>
        <ProjectForm />
      </section>
    </AppShell>
  );
}
