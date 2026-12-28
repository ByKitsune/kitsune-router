import { parseSuffix } from "open-sse/translator/concerns/thinkingUnified.js";
import { stripModelContextMarker } from "open-sse/utils/modelMarkers.js";

// A catalog ID may itself end in parentheses. Check the literal again after
// removing a client marker, before treating any suffix as a request option.
export function catalogSelector(id, known) {
  if (known(id)) return id;
  const model = stripModelContextMarker(id).model;
  if (model !== id && known(model)) return model;
  const { cleanModel, override } = parseSuffix(model);
  if (!override) return model;
  return known(cleanModel) ? cleanModel : stripModelContextMarker(cleanModel).model;
}
