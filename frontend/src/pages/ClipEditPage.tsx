import { useParams } from "react-router-dom";
import { ClipEditor } from "../editor/ClipEditor";

export function ClipEditPage() {
  const { clipId } = useParams<{ clipId: string }>();
  return <ClipEditor key={clipId ?? ""} clipId={clipId ?? ""} />;
}
