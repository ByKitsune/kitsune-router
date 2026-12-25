// Also used by the manual preview. Keep file access and dashboard key lookup
// out of this module: only the server can choose an automatic credential.
const placeholder = /^(?:sk_(?:9|zen|kitsune[-_]?)router|<[^<>]+>|your[-_](?:api[-_])?key(?:[-_]here)?|sk-\.{3}|undefined|null|\*+)$/i;

export function isLiteralKey(value) {
  return typeof value === "string" && value.length > 0 && !placeholder.test(value)
    && !/[\s\p{Cc}]|\$\{|\{(?:file|env):/iu.test(value);
}

export function isHermesKey(value) {
  return isLiteralKey(value) && /^[A-Za-z0-9+./_:@=-]+$/.test(value);
}
