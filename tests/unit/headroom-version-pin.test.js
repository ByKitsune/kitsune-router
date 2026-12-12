import { describe, expect, it } from "vitest";
import { HEADROOM_VERSION } from "../../src/lib/headroom/profile.js";
import { TOKEN_SAVER_VERSIONS } from "../../src/app/(dashboard)/dashboard/endpoint/endpointConstants.js";

// The dashboard Token Saver panel and the managed-profile installer carry
// independent literals for the Headroom version. They must not drift apart:
// the panel's "update available" check compares against this pin.
describe("Headroom version pins", () => {
  it("keeps the dashboard pin equal to the managed profile pin", () => {
    expect(TOKEN_SAVER_VERSIONS.headroom).toBe(HEADROOM_VERSION);
  });
});
