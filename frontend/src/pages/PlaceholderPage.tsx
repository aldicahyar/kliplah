import { AppShell } from "../components/AppShell";

export interface PlaceholderPageProps {
  title: string;
  subtitle: string;
  summary: string;
  description: string;
}

export function PlaceholderPage({
  title,
  subtitle,
  summary,
  description,
}: PlaceholderPageProps) {
  return (
    <AppShell summary={summary}>
      <header className="section-head">
        <div>
          <h1>{title}</h1>
          <p className="section-deck">{subtitle}</p>
        </div>
        <span className="caps">Menunggu aktif</span>
      </header>
      <p className="standfirst">{description}</p>
    </AppShell>
  );
}
