import { getModelKind } from "@/shared/constants/models.js";
import { declaredModelCaps } from "@/shared/utils/providerCustomModels.js";
import { chatDeclarationCaps, mergeDeclaration } from "@/shared/utils/routeDeclarations.js";

export const unlisted = row => row?.caps?.unlisted === true || row?.unlisted === true;

// One physical model may have rows under an alias and a stable provider ID.
// Visibility is a veto, not whichever key happened to be read last. Keep it
// local to this service: an embedding declaration cannot hide a chat route.
export function indexDeclaration(index, row, { providerId, apiType }) {
  const id = row.id.trim();
  const kind = getModelKind(row, "llm");
  let kinds = index.get(id);
  if (!kinds) index.set(id, kinds = new Map());
  const caps = { ...row.caps, ...declaredModelCaps(row) };
  kinds.set(kind, mergeDeclaration(kinds.get(kind), { ...row, id, caps }, kind, providerId, apiType));
}

// Image understanding is dispatched as chat. Match the runtime overlay:
// a chat declaration takes precedence, including explicit negative flags,
// while the vision declaration can still supply fields the chat row omits.
export function declarationForKind(kinds, kind) {
  if (!kinds || (kind !== "llm" && kind !== "imageToText")) return kinds?.get(kind);
  const chat = kinds.get("llm");
  const vision = kinds.get("imageToText");
  if (!chat && !vision) return;
  const caps = chatDeclarationCaps(chat, vision);
  return !vision && caps === chat.caps ? chat : { ...vision, ...chat, kind, caps };
}
