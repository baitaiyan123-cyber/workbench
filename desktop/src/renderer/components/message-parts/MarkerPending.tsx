import type { StructuredMarkerKind } from "../../lib/structuredMarkers";

const LABELS: Record<StructuredMarkerKind, string> = {
  chart: "图表生成中…",
  table: "表格生成中…",
  image: "图片生成中…",
};

export function MarkerPending({ marker }: { marker: StructuredMarkerKind }) {
  return (
    <div className="part-marker-pending" data-testid="marker-pending">
      <span className="marker-pending-spinner" aria-hidden="true" />
      {LABELS[marker]}
    </div>
  );
}
