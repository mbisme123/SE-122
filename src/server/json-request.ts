export type JsonStructureInspection = {
  valid: boolean;
  hasDuplicateKeys: boolean;
  depthExceeded: boolean;
};

type Frame =
  | {
      kind: "object";
      expect: "key_or_end" | "colon" | "value" | "comma_or_end";
      keys: Set<string>;
    }
  | {
      kind: "array";
      expect: "value_or_end" | "comma_or_end";
    };

export function inspectJsonStructure(
  raw: string,
  maxDepth = 32,
): JsonStructureInspection {
  let i = 0;
  const len = raw.length;
  const stack: Frame[] = [];
  let rootDone = false;

  const skipWs = () => {
    while (i < len) {
      const ch = raw.charCodeAt(i);
      if (ch === 0x20 || ch === 0x09 || ch === 0x0a || ch === 0x0d) {
        i++;
      } else {
        break;
      }
    }
  };

  const readStringSlice = (): string | null => {
    if (raw[i] !== '"') return null;
    const start = i;
    i++;
    while (i < len) {
      const ch = raw[i]!;
      if (ch === "\\") {
        i += 2;
        if (i > len) return null;
        continue;
      }
      if (ch === '"') {
        i++;
        return raw.slice(start, i);
      }
      i++;
    }
    return null;
  };

  const readPrimitive = (): boolean => {
    const start = i;
    while (i < len) {
      const ch = raw[i]!;
      if (
        ch === " " ||
        ch === "\t" ||
        ch === "\n" ||
        ch === "\r" ||
        ch === "," ||
        ch === "]" ||
        ch === "}"
      ) {
        break;
      }
      i++;
    }
    return i > start;
  };

  const finishValue = () => {
    const top = stack.at(-1);
    if (!top) {
      rootDone = true;
      return;
    }
    top.expect = "comma_or_end";
  };

  while (i < len) {
    skipWs();
    if (i >= len) break;

    const top = stack.at(-1);
    if (!top) {
      if (rootDone) {
        return { valid: false, hasDuplicateKeys: false, depthExceeded: false };
      }
      const ch = raw[i]!;
      if (ch === "{") {
        if (stack.length + 1 > maxDepth) {
          return { valid: true, hasDuplicateKeys: false, depthExceeded: true };
        }
        i++;
        stack.push({
          kind: "object",
          expect: "key_or_end",
          keys: new Set<string>(),
        });
      } else if (ch === "[") {
        if (stack.length + 1 > maxDepth) {
          return { valid: true, hasDuplicateKeys: false, depthExceeded: true };
        }
        i++;
        stack.push({ kind: "array", expect: "value_or_end" });
      } else if (ch === '"') {
        if (readStringSlice() === null) {
          return {
            valid: false,
            hasDuplicateKeys: false,
            depthExceeded: false,
          };
        }
        finishValue();
      } else {
        if (!readPrimitive()) {
          return {
            valid: false,
            hasDuplicateKeys: false,
            depthExceeded: false,
          };
        }
        finishValue();
      }
      continue;
    }

    if (top.kind === "object") {
      if (top.expect === "key_or_end") {
        if (raw[i] === "}") {
          if (top.keys.size > 0) {
            return {
              valid: false,
              hasDuplicateKeys: false,
              depthExceeded: false,
            };
          }
          i++;
          stack.pop();
          finishValue();
          continue;
        }
        const slice = readStringSlice();
        if (slice === null) {
          return {
            valid: false,
            hasDuplicateKeys: false,
            depthExceeded: false,
          };
        }
        let decodedKey: string;
        try {
          decodedKey = JSON.parse(slice) as string;
        } catch {
          return {
            valid: false,
            hasDuplicateKeys: false,
            depthExceeded: false,
          };
        }
        if (top.keys.has(decodedKey)) {
          return { valid: true, hasDuplicateKeys: true, depthExceeded: false };
        }
        top.keys.add(decodedKey);
        top.expect = "colon";
        continue;
      }

      if (top.expect === "colon") {
        if (raw[i] !== ":") {
          return {
            valid: false,
            hasDuplicateKeys: false,
            depthExceeded: false,
          };
        }
        i++;
        top.expect = "value";
        continue;
      }

      if (top.expect === "value") {
        const ch = raw[i]!;
        if (ch === "{") {
          if (stack.length + 1 > maxDepth) {
            return {
              valid: true,
              hasDuplicateKeys: false,
              depthExceeded: true,
            };
          }
          i++;
          stack.push({
            kind: "object",
            expect: "key_or_end",
            keys: new Set<string>(),
          });
        } else if (ch === "[") {
          if (stack.length + 1 > maxDepth) {
            return {
              valid: true,
              hasDuplicateKeys: false,
              depthExceeded: true,
            };
          }
          i++;
          stack.push({ kind: "array", expect: "value_or_end" });
        } else if (ch === '"') {
          if (readStringSlice() === null) {
            return {
              valid: false,
              hasDuplicateKeys: false,
              depthExceeded: false,
            };
          }
          top.expect = "comma_or_end";
        } else {
          if (!readPrimitive()) {
            return {
              valid: false,
              hasDuplicateKeys: false,
              depthExceeded: false,
            };
          }
          top.expect = "comma_or_end";
        }
        continue;
      }

      // top.expect === "comma_or_end"
      if (raw[i] === ",") {
        i++;
        top.expect = "key_or_end";
        continue;
      }
      if (raw[i] === "}") {
        i++;
        stack.pop();
        finishValue();
        continue;
      }
      return { valid: false, hasDuplicateKeys: false, depthExceeded: false };
    }

    // top.kind === "array"
    if (top.expect === "value_or_end") {
      if (raw[i] === "]") {
        i++;
        stack.pop();
        finishValue();
        continue;
      }
      const ch = raw[i]!;
      if (ch === "{") {
        if (stack.length + 1 > maxDepth) {
          return { valid: true, hasDuplicateKeys: false, depthExceeded: true };
        }
        i++;
        stack.push({
          kind: "object",
          expect: "key_or_end",
          keys: new Set<string>(),
        });
      } else if (ch === "[") {
        if (stack.length + 1 > maxDepth) {
          return { valid: true, hasDuplicateKeys: false, depthExceeded: true };
        }
        i++;
        stack.push({ kind: "array", expect: "value_or_end" });
      } else if (ch === '"') {
        if (readStringSlice() === null) {
          return {
            valid: false,
            hasDuplicateKeys: false,
            depthExceeded: false,
          };
        }
        top.expect = "comma_or_end";
      } else {
        if (!readPrimitive()) {
          return {
            valid: false,
            hasDuplicateKeys: false,
            depthExceeded: false,
          };
        }
        top.expect = "comma_or_end";
      }
      continue;
    }

    // array comma_or_end
    if (raw[i] === ",") {
      i++;
      top.expect = "value_or_end";
      continue;
    }
    if (raw[i] === "]") {
      i++;
      stack.pop();
      finishValue();
      continue;
    }
    return { valid: false, hasDuplicateKeys: false, depthExceeded: false };
  }

  return {
    valid: rootDone && stack.length === 0,
    hasDuplicateKeys: false,
    depthExceeded: false,
  };
}

export function hasDuplicateJsonKeys(raw: string, maxDepth = 32): boolean {
  const result = inspectJsonStructure(raw, maxDepth);
  return result.hasDuplicateKeys || result.depthExceeded || !result.valid;
}
