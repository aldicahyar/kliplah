import { useRef, useState } from "react";
import type { BumperPreview } from "../../../api/bumper";
import type { AssetOut } from "../../../api/system";
import { formatSeconds } from "../../audio/audioUi";
import { BUMPER_TABLE, wholeTenths, type VideoBumper } from "../../bumper/bumperDoc";
import { GestureSliderInput } from "../../properties/SliderField";
import { MoveSlider } from "../cover/CoverFraming";
import { CoverError, CoverStatus } from "../cover/CoverNotes";
import { useOpenRef } from "../useOpenRef";
import type { BumperEdit } from "./bumperEdit";
import { useHideVideo } from "./useHideVideo";
import { useVideoUpload } from "./useVideoUpload";
import { VideoPrompt } from "./VideoPrompt";
import { VolumeSlider } from "./VolumeSlider";

const { limits, defaults } = BUMPER_TABLE;
const ACCEPTED = "video/mp4,video/quicktime,video/webm,.mp4,.mov,.webm";

const LOCKED = "Video sudah diunggah, tetapi klip sedang dikunci. Pilih videonya nanti.";

export interface VideoBumperPanelProps extends BumperEdit {
  clipId: string;
  video: VideoBumper | null;
  locked: boolean;
  /** All videos, hidden ones too; undefined until they are known. */
  assets: AssetOut[] | undefined;
  listError: string | null;
  bumperPreview: BumperPreview | null;
  onShow: () => void;
}

function VideoControls({
  video, length, bumperPreview, position, preview, commit,
}: Pick<VideoBumperPanelProps, "bumperPreview" | keyof BumperEdit> & { video: VideoBumper; length: number }) {
  const place = bumperPreview?.pictures[0] ?? null;
  const patch = (change: Partial<Omit<VideoBumper, "kind">>) =>
    preview({ type: "patchBumper", position, patch: { kind: "video", ...change } });
  const lastStart = Math.max(0, Math.round((length - video.duration) * 1000) / 1000);
  return (
    <>
      <div className="editor-field">
        <span aria-hidden="true">{`Mulai dari (${formatSeconds(video.trim_start)})`}</span>
        <GestureSliderInput
          aria-label="Mulai dari"
          min={0}
          max={lastStart}
          step={limits.step}
          value={video.trim_start}
          onPreviewValue={(trim_start) => patch({ trim_start })}
          onCommit={commit}
        />
      </div>
      <VolumeSlider
        label="Volume video"
        value={video.volume ?? defaults.video_volume[position]}
        onChange={(volume) => patch({ volume })}
        onCommit={commit}
      />
      <MoveSlider
        label="Kiri-kanan"
        place={place && video.x}
        canMove={place?.can_move_x ?? false}
        stuckText="Lebar video sudah pas."
        onMove={(x) => patch({ x })}
        onCommit={commit}
      />
      <MoveSlider
        label="Atas-bawah"
        place={place && video.focus_y}
        canMove={place?.can_move_y ?? false}
        stuckText="Tinggi video sudah pas."
        onMove={(focus_y) => patch({ focus_y })}
        onCommit={commit}
      />
    </>
  );
}

export function VideoBumperPanel(props: VideoBumperPanelProps) {
  const { clipId, video, locked, assets, listError, position, dispatch, onShow } = props;
  const { uploading, error, upload } = useVideoUpload();
  const hiding = useHideVideo();
  const openRef = useOpenRef();
  const [refused, setRefused] = useState<string | null>(null);
  const latestRef = useRef({ video, locked });
  latestRef.current = { video, locked };

  const use = (asset: AssetOut) => {
    const current = latestRef.current.video; // an upload may end long after it was started
    if (asset.id !== current?.asset_id) {
      const [shortest, longest] = limits[position];
      // The server takes videos that are a few frames short of the shortest bumper.
      const duration = Math.max(shortest, Math.min(wholeTenths(asset.duration_sec ?? 0), longest));
      dispatch({
        type: "setBumper",
        position,
        bumper: {
          kind: "video", asset_id: asset.id, duration, transition: current?.transition ?? "fade", trim_start: 0,
          volume: current?.volume ?? defaults.video_volume[position], x: 0.5, focus_y: 0.5,
        },
      });
    }
    onShow();
  };
  const handleFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setRefused(null);
    const asset = await upload(file);
    if (!asset || !openRef.current) return;
    if (latestRef.current.locked) setRefused(LOCKED);
    else use(asset);
  };
  const listed = assets?.filter((asset) => !asset.hidden);
  const length = assets?.find((asset) => asset.id === video?.asset_id)?.duration_sec ?? null;

  return (
    <>
      <label className={`editor-btn cover-upload${uploading ? " is-disabled" : ""}`}>
        <span>Unggah video</span>
        <input
          type="file"
          aria-label="Unggah video"
          className="sr-only"
          accept={ACCEPTED}
          disabled={uploading}
          onChange={(e) => void handleFile(e)}
        />
      </label>
      <CoverStatus text={uploading ? "Mengunggah dan menyiapkan video..." : null} />
      <CoverError text={error ?? refused ?? hiding.error ?? listError} />
      {listed?.length === 0 ? (
        <p className="key-footnote">Belum ada video. Unggah MP4, MOV, atau WEBM, paling lama 30 detik.</p>
      ) : null}
      {listed?.length ? (
        <ul className="bumper-videos">
          {listed.map((asset) => {
            const name = asset.name || asset.id;
            const inUse = asset.id === video?.asset_id;
            return (
              <li key={asset.id}>
                <span className="bumper-video-name" title={name}>{name}</span>
                <span className="key-footnote tabular">{formatSeconds(asset.duration_sec ?? 0)}</span>
                <button
                  type="button"
                  className={`editor-btn${inUse ? " is-active" : ""}`}
                  aria-label={`Pakai ${name}`}
                  aria-pressed={inUse}
                  onClick={() => use(asset)}
                >
                  {inUse ? "Dipakai" : "Pakai"}
                </button>
                <button
                  type="button"
                  className="editor-btn"
                  aria-label={`Sembunyikan ${name}`}
                  onClick={() => hiding.hide(asset)}
                >
                  Sembunyikan
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
      <VideoPrompt clipId={clipId} position={position} />
      {video && length !== null ? <VideoControls {...props} video={video} length={length} /> : null}
    </>
  );
}
