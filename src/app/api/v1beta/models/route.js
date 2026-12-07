import { API_CORS_HEADERS } from "@/shared/utils/cors.js";
import { listGeminiModels } from "./catalog.js";

/**
 * Handle CORS preflight
 */
export async function OPTIONS() {
  return new Response(null, {
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, OPTIONS",
      "Access-Control-Allow-Headers": API_CORS_HEADERS["Access-Control-Allow-Headers"]
    }
  });
}

/**
 * GET /v1beta/models - Gemini compatible models list
 * Returns models in Gemini API format
 */
export async function GET() {
  return Response.json({ models: listGeminiModels() }, { headers: { "Access-Control-Allow-Origin": "*" } });
}
