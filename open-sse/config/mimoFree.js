import channel from "../providers/registry/mimo-free.js";

// The registry records that Xiaomi ended this service, not the underlying
// models on other services. This is not inferred from hidden/deprecated flags.
export function isRetiredMiMoChannel(provider) {
  return provider === channel.id || provider === channel.alias;
}
