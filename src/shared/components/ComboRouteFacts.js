import { MODEL_LIMIT_FIELDS } from "@/shared/utils/providerCustomModels";
import CapacityBadges from "./CapacityBadges";
import ModelLifecycleBadge from "./ModelLifecycleBadge";

export default function ComboRouteFacts({ model, info, summary = false, limits = true, kind = "llm" }) {
  const { caps, status, nested, sharedCaps, levels } = info || {};
  const shared = nested ? sharedCaps : caps;
  const some = nested && caps && (caps.vision && !shared?.vision || caps.audioInput && !shared?.audioInput ||
    caps.pdf && !shared?.pdf || caps.videoInput && !shared?.videoInput || caps.reasoning && !shared?.reasoning);
  return (
    <span className="inline-flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[11px] leading-4 text-text-muted">
      {!info?.nested && model && <ModelLifecycleBadge route={info?.route || model} kind={kind} />}
      {status && (
        <span className="rounded bg-warning/10 px-1.5 py-0.5 font-medium text-warning">
          {status === "disabled" ? "Disabled" : status === "inactive" ? (info.nested ? "No available models" : "No eligible account") :
            status === "recursive" ? "Recursive route" : status === "invalid" ? "Invalid model ID" : "Not listed"}
        </span>
      )}
      {info?.hasDisabled && <span className="text-warning">Includes unavailable models</span>}
      <CapacityBadges caps={shared} size={15} />
      {shared?.tools && <span>Tools</span>}
      {shared?.pdf && <span>PDF</span>}
      {shared?.videoInput && <span>Video input</span>}
      {some && <span className="inline-flex items-center gap-1">
        Some models:
        <CapacityBadges caps={{
          vision: caps.vision && !shared?.vision, audioInput: caps.audioInput && !shared?.audioInput,
          reasoning: caps.reasoning && !shared?.reasoning,
        }} size={15} />
        {caps.pdf && !shared?.pdf && <span>PDF</span>}
        {caps.videoInput && !shared?.videoInput && <span>Video input</span>}
      </span>}
      {caps?.vision && caps.audioInput && !info.combined && <span>Images and audio need separate models</span>}
      {limits && levels?.length > 0 && <span>Reasoning levels: {levels.join(", ")}</span>}
      {limits && caps && MODEL_LIMIT_FIELDS.map(({ key, label }) => {
        const value = caps[key];
        const known = Number.isSafeInteger(value) && value > 0;
        if (!known && (!summary || key === "maxInput")) return null;
        return <span key={key} className="inline-flex items-baseline gap-1">
          {label}
          {known ? <span className="font-medium tabular-nums text-text-main">{value.toLocaleString()}</span>
            : <span aria-label="Not reported" title="Not reported">—</span>}
        </span>;
      })}
    </span>
  );
}
