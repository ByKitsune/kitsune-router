import PropTypes from "prop-types";
import { CapacityBadges } from "@/shared/components";
import ModelLifecycleBadge from "@/shared/components/ModelLifecycleBadge";
import { getModelKind } from "@/shared/constants/models";
import { MODEL_KIND_LABELS } from "@/shared/utils/providerCustomModels";

export default function ModelRow({ model, fullModel, copied, onCopy, testStatus, onDeleteAlias, onTest, isTesting, onDisable, caps, thinkingSuffix, onEditCaps, serviceTierWarning, testDisabledReason }) {
  const displayModel = thinkingSuffix ? `${fullModel}(${thinkingSuffix})` : fullModel;
  const kind = getModelKind(model, "llm");
  const copyKey = `${kind}-${model.id}`;
  const borderColor = testStatus === "ok" ? "border-green-500/40" : testStatus === "error" ? "border-red-500/40" : "border-border";
  return (
    <div role="group" aria-label={displayModel} className={`provider-model-row group min-w-0 rounded-lg border ${borderColor}`}>
      <div className="flex min-w-0 items-start gap-2.5">
        <span aria-hidden="true" className={`material-symbols-outlined shrink-0 text-[19px] ${testStatus === "ok" ? "text-green-500" : testStatus === "error" ? "text-red-500" : "text-text-muted"}`}>
          {testStatus === "ok" ? "check_circle" : testStatus === "error" ? "cancel" : "smart_toy"}
        </span>
        <div className="min-w-0 flex-1">
          <code className="block break-all font-mono text-xs leading-5 text-text-main">{displayModel}</code>
          <div className="mt-1 flex min-w-0 flex-wrap items-center gap-1.5 text-[11px] text-text-muted">
            {kind !== "llm" && <span className="font-medium text-primary">{MODEL_KIND_LABELS[kind] || kind}</span>}
            {model.name && model.name !== model.id && <span className="break-all" data-i18n-skip>{model.name}</span>}
            {model.isFree && <span className="text-green-600">FREE</span>}
            {model.caps?.unlisted && <span>Unlisted</span>}
            <ModelLifecycleBadge route={fullModel} kind={kind} />
            <CapacityBadges caps={caps} size={14} />
            {testStatus && <span role="status" className="sr-only">{testStatus === "ok" ? "Model is reachable" : "Model not reachable"}</span>}
          </div>
        </div>
      </div>
      <div className="provider-model-actions">
        {onEditCaps && <button type="button" onClick={onEditCaps} title="Configure capabilities" aria-label="Configure capabilities">
          <span aria-hidden="true" className="material-symbols-outlined text-[16px]">tune</span>
          <span className="sr-only">Capabilities</span>
        </button>}
        {onTest && <button type="button" onClick={() => onTest(model.id)} aria-label={`Test ${displayModel}`} title={testDisabledReason || "Test model with the selected settings"} disabled={isTesting || !!testDisabledReason}>
          <span aria-hidden="true" className={`material-symbols-outlined text-[16px] ${isTesting ? "animate-spin" : ""}`}>{isTesting ? "progress_activity" : "science"}</span>
          {isTesting ? "Testing..." : "Test"}
        </button>}
        <button type="button" onClick={() => onCopy(displayModel, copyKey)} aria-label={`Copy ${displayModel}`}>
          <span aria-hidden="true" className="material-symbols-outlined text-[16px]">{copied === copyKey ? "check" : "content_copy"}</span>
          {copied === copyKey ? "Copied!" : "Copy"}
        </button>
        {onDisable && <button type="button" onClick={onDisable} title="Disable this model" aria-label="Disable this model">
          <span aria-hidden="true" className="material-symbols-outlined text-[16px]">block</span>
        </button>}
        {onDeleteAlias && <button type="button" onClick={() => onDeleteAlias(model)} className="hover:!bg-red-500/10 hover:!text-red-500" title="Remove custom model" aria-label="Remove custom model">
          <span aria-hidden="true" className="material-symbols-outlined text-[16px]">delete</span>
        </button>}
      </div>
      {serviceTierWarning && <p className="mt-2 text-[11px] leading-relaxed text-amber-700 dark:text-amber-400">{serviceTierWarning}</p>}
    </div>
  );
}

ModelRow.propTypes = {
  model: PropTypes.shape({ id: PropTypes.string.isRequired }).isRequired,
  fullModel: PropTypes.string.isRequired,
  copied: PropTypes.string,
  onCopy: PropTypes.func.isRequired,
  testStatus: PropTypes.oneOf(["ok", "error"]),
  onDeleteAlias: PropTypes.func,
  onTest: PropTypes.func,
  isTesting: PropTypes.bool,
  onDisable: PropTypes.func,
  caps: PropTypes.object,
  thinkingSuffix: PropTypes.string,
  onEditCaps: PropTypes.func,
  serviceTierWarning: PropTypes.string,
  testDisabledReason: PropTypes.string,
};
