// Account credentials and request bodies must not follow an upstream redirect
// to an unapproved destination. Callers should configure the canonical API URL.
export const ACCOUNT_REDIRECT_STATUSES = Object.freeze([301, 302, 303, 307, 308]);
export const UPSTREAM_DELIVERY_UNCONFIRMED = "UPSTREAM_DELIVERY_UNCONFIRMED";

// Internal response-header deadlines may expire after a provider has read
// an upload. Caller AbortSignal reasons must still propagate unchanged.
export class UpstreamHeadersTimeout extends Error {
  constructor() { super("fetch connect timeout"); }
}
