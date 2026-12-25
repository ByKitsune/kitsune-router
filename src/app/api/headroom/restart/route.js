import { manageHeadroom } from "../manage.js";

export const dynamic = "force-dynamic";

export async function POST() {
  return manageHeadroom("restart");
}
