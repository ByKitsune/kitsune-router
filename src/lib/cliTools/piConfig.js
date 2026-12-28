// Browser and server share the limits and the Pi-to-gateway effort vocabulary.
export const PI_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
export const PI_MAX_MODELS = 4096;
export const PI_MAX_TOKENS = 2147483647;
export const piLevel = level => level === "off" ? "none" : level;
export const isPiLimit = value => Number.isSafeInteger(value) && value > 0 && value <= PI_MAX_TOKENS;

// Pi enables unspecified levels through high. Explicit nulls hide unsupported
// levels; xhigh and max must be opted in. Do not guess a binary mode's effort.
export function piThinkingMap(levels, canDisable) {
  if (!Array.isArray(levels) || !PI_LEVELS.some(level => level !== "off" && levels.includes(level))) return;
  return Object.fromEntries(PI_LEVELS.map(level => {
    const value = piLevel(level);
    return [level, levels.includes(value) && !(level === "off" && canDisable === false) ? value : null];
  }));
}
