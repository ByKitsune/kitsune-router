import PropTypes from "prop-types";
import { getSavedModelLifecycle } from "@/shared/utils/modelPickerFilter";
import { translate } from "@/i18n/runtime";

const LABELS = { retired: "Retired", scheduled: "Retirement announced", deprecated: "Deprecated" };

export default function ModelLifecycleBadge({ route, provider, model, kind, showRoute = false }) {
  const lifecycle = getSavedModelLifecycle({ route, provider, model, kind });
  const label = LABELS[lifecycle?.status];
  if (!label) return null;
  return (
    <span className="inline-flex max-w-full flex-wrap items-center gap-1 text-xs" title={lifecycle.notice || lifecycle.shutdownDate}>
      {showRoute && <code className="break-all text-text-muted">{route}</code>}
      <span className="rounded border border-warning/30 bg-warning/10 px-1.5 py-0.5 font-sans text-[10px] font-medium text-warning">{translate(label)}</span>
    </span>
  );
}

ModelLifecycleBadge.propTypes = {
  route: PropTypes.string,
  provider: PropTypes.string,
  model: PropTypes.string,
  kind: PropTypes.string,
  showRoute: PropTypes.bool,
};
