import PropTypes from "prop-types";
import { Select, Toggle } from "@/shared/components";

const API_TYPE_OPTIONS = [
  { value: "chat", label: "Chat Completions" },
  { value: "responses", label: "Responses API" },
];

export default function CompatibleApiOptions({ apiType, forceStream, disabled, onChange }) {
  return (
    <>
      <Select
        label="API Type"
        options={API_TYPE_OPTIONS}
        value={apiType}
        onChange={(event) => onChange({ apiType: event.target.value })}
        disabled={disabled}
      />
      <Toggle
        label="Force streaming upstream"
        description="Request SSE from this provider even when the client wants a single JSON response."
        checked={forceStream}
        onChange={(value) => onChange({ forceStream: value })}
        disabled={disabled}
      />
    </>
  );
}

CompatibleApiOptions.propTypes = {
  apiType: PropTypes.string.isRequired,
  forceStream: PropTypes.bool.isRequired,
  disabled: PropTypes.bool.isRequired,
  onChange: PropTypes.func.isRequired,
};
