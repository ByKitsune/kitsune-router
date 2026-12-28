import { getRecordedAccounts } from "@/lib/db/repos/requestDetailsRepo.js";
import { recordedSuggestions } from "../suggestions.js";

export function GET(request) {
  return recordedSuggestions(request, "accounts", getRecordedAccounts);
}
