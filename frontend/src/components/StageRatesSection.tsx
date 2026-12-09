import { useId, useState } from "react";
import { useStageRates, type StageRate } from "../api/system";
import {
  STAGE_RATE_LABELS,
  estimateTotalSec,
  formatBasis,
  formatRate,
} from "../lib/estimates";
import { canNotify, readNotifyEnabled, writeNotifyEnabled } from "../lib/notifyPrefs";
import { EditorialCheckbox } from "./EditorialCheckbox";
import { LoadingRule } from "./LoadingRule";

function rowLabel(stage: string, model: string | null | undefined): string {
  const base = STAGE_RATE_LABELS[stage] ?? stage;
  if (stage === "transcribe" && model) {
    return `${base} ${model}`;
  }
  return base;
}

function formatCell(rate: StageRate | undefined): string {
  if (!rate) {
    return "—";
  }
  return `${formatRate(rate)} · ${formatBasis(rate)}`;
}

export function StageRatesSection() {
  const minutesId = useId();
  const headingId = useId();
  const ratesQuery = useStageRates();
  const [minutesText, setMinutesText] = useState("30");

  const supported = canNotify();
  const [notifyEnabled, setNotifyEnabled] = useState(() =>
    supported ? readNotifyEnabled() && Notification.permission === "granted" : false,
  );
  const [permissionDenied, setPermissionDenied] = useState(false);

  const handleToggleNotify = async (next: boolean) => {
    if (!supported) {
      return;
    }
    if (!next) {
      writeNotifyEnabled(false);
      setNotifyEnabled(false);
      setPermissionDenied(false);
      return;
    }
    try {
      const result = await Notification.requestPermission();
      if (result === "granted") {
        writeNotifyEnabled(true);
        setNotifyEnabled(true);
        setPermissionDenied(false);
      } else {
        writeNotifyEnabled(false);
        setNotifyEnabled(false);
        setPermissionDenied(true);
      }
    } catch {
      writeNotifyEnabled(false);
      setNotifyEnabled(false);
      setPermissionDenied(true);
    }
  };

  const data = ratesQuery.data;
  const utuhRows = data ? data.rates.filter((r) => r.group === "utuh") : [];
  const potonganByKey = new Map<string, StageRate>();
  if (data) {
    for (const r of data.rates) {
      if (r.group === "potongan") {
        potonganByKey.set(`${r.stage}:${r.model ?? ""}`, r);
      }
    }
  }

  const parsedMinutes = Number(minutesText);
  const validMinutes =
    minutesText.trim() !== "" && Number.isFinite(parsedMinutes) && parsedMinutes >= 1;
  const totalSec =
    data && validMinutes
      ? estimateTotalSec(data.rates, {
          minutes: parsedMinutes,
          group: "utuh",
          whisperModel: data.app_whisper_model,
          momentSource: data.app_moment_source,
        })
      : null;
  const totalLabel = totalSec !== null ? `~${Math.round(totalSec / 60)} menit` : "—";

  return (
    <section className="settings-section stage-rates-section" aria-labelledby={headingId}>
      <h2 id={headingId}>Durasi per Tahap</h2>
      {ratesQuery.isLoading ? (
        <LoadingRule label="Memuat laju per tahap" />
      ) : ratesQuery.isError ? (
        <p className="caps-note">Gagal memuat laju per tahap.</p>
      ) : data ? (
        <>
          <table className="limits-table">
            <thead>
              <tr>
                <th scope="col" className="caps">Tahap</th>
                <th scope="col" className="caps">Video utuh</th>
                <th scope="col" className="caps">Potongan</th>
              </tr>
            </thead>
            <tbody>
              {utuhRows.map((u) => {
                const key = `${u.stage}:${u.model ?? ""}`;
                const p = potonganByKey.get(key);
                const perHeight = u.per_height ?? p?.per_height;
                return (
                  <tr key={key}>
                    <td>
                      {rowLabel(u.stage, u.model)}
                      {typeof perHeight === "number" && perHeight > 0 ? (
                        <div className="caps-note">{`per menit video ${perHeight}p`}</div>
                      ) : null}
                    </td>
                    <td className="tabular">{formatCell(u)}</td>
                    <td className="tabular">{formatCell(p)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>

          <div className="stage-rates-total">
            <label htmlFor={minutesId}>Perkiraan total untuk video</label>
            <input
              id={minutesId}
              type="number"
              min={1}
              className="editorial-input tabular limits-input"
              value={minutesText}
              onWheel={(e) => e.currentTarget.blur()}
              onChange={(e) => setMinutesText(e.target.value)}
            />
            <span>menit, pengaturan sekarang:</span>
            <strong className="tabular">{totalLabel}</strong>
            <span>(utuh)</span>
          </div>

          <p className="caps-note stage-rates-note">
            Dihitung dari project yang selesai di komputer ini; minimal 3 project per tahap,
            selain itu rumus bawaan.
          </p>
        </>
      ) : null}

      <div className="stage-rates-notify">
        <EditorialCheckbox
          checked={notifyEnabled}
          disabled={!supported}
          label="Beri tahu saat project selesai atau gagal"
          onChange={(checked) => void handleToggleNotify(checked)}
        />
        {!supported ? (
          <p className="caps-note stage-rates-note">
            Browser ini tidak mendukung pemberitahuan
          </p>
        ) : permissionDenied ? (
          <p className="caps-note stage-rates-note">
            Izin ditolak di browser; ubah di pengaturan situs
          </p>
        ) : null}
      </div>
    </section>
  );
}
