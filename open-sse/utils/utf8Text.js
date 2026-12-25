import { Buffer } from "node:buffer";

// For byte-limited readers only: the caller owns the wire/expanded budgets
// and deadline. Consume borrowed views synchronously. Small fragments share
// one reusable slab so byte-at-a-time inputs do not grow segment metadata.
export function createUtf8Text(slabSize, declaredLength = null) {
  const utf8 = new TextDecoder("utf-8", { fatal: true });
  const parts = [];
  let slab;
  let used = 0;
  let bytes = 0;
  const decode = chunk => parts.push(utf8.decode(chunk, { stream: true }));
  return {
    get bytes() { return bytes; },
    append(chunk) {
      if (!chunk.byteLength) return;
      bytes += chunk.byteLength;
      if (chunk.byteLength >= slabSize || (bytes === chunk.byteLength && bytes === declaredLength)) {
        if (used) { decode(slab.subarray(0, used)); used = 0; }
        decode(chunk);
        return;
      }
      slab ??= Buffer.allocUnsafe(slabSize);
      const available = slabSize - used;
      if (chunk.byteLength < available) {
        slab.set(chunk, used);
        used += chunk.byteLength;
        return;
      }
      slab.set(chunk.subarray(0, available), used);
      decode(slab);
      used = chunk.byteLength - available;
      if (used) slab.set(chunk.subarray(available));
    },
    finish() {
      const tail = utf8.decode(used ? slab.subarray(0, used) : undefined);
      if (!parts.length) return tail;
      if (tail) parts.push(tail);
      const text = parts.length === 1 ? parts[0] : parts.join("");
      parts.length = 0;
      return text;
    },
  };
}
