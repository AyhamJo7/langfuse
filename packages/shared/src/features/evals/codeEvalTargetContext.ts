/**
 * A code evaluator has no stored target. A trace rule hands it `ctx.trace`,
 * an observation or experiment rule hands it `ctx.observation`, and the other
 * context is missing. These helpers detect code that reads the missing one.
 * The scan is a heuristic, so callers must only warn or enrich an error with
 * it, never block on it.
 */

import type { CodeEvalPayload } from "../../server/evals/codeEvalDispatcherTypes";
import { TopicsTargetObject } from "./types";

type CodeEvalSourceLanguage = "PYTHON" | "TYPESCRIPT";
type CodeEvalContextKey = CodeEvalPayload["targetType"];

const UNAVAILABLE_CONTEXT_FIELDS: Record<CodeEvalContextKey, string[]> = {
  observation: ["input", "output", "metadata", "toolCalls", "tool_calls"],
  trace: ["threads"],
};

const TARGET_TYPE_FIELDS = ["targetType", "target_type"];

const DEFAULT_CONTEXT_PARAMETER = "ctx";

const EVALUATE_PARAMETER_PATTERN =
  /(?:function\s+evaluate|def\s+evaluate|(?<![\w$])evaluate\s*=\s*(?:async\s*)?(?:function\s*)?)\s*\(\s*([A-Za-z_$][\w$]*)/;

const MISSING_CONTEXT_HINT: Record<CodeEvalContextKey, string> = {
  observation:
    "This evaluator reads ctx.observation, but it runs on a trace rule, where only ctx.trace is available. Read ctx.trace.threads, or attach the evaluator to an observation or experiment rule.",
  trace:
    "This evaluator reads ctx.trace, but it runs on an observation or experiment rule, where only ctx.observation is available. Read ctx.observation, or attach the evaluator to a trace rule.",
};

const CONTEXT_MEMBER_ACCESS_PATTERN =
  /(?<![\w$])([A-Za-z_$][\w$]*)\s*\??\.\s*([A-Za-z_$][\w$]*)/g;

const DESTRUCTURING_PATTERN = /\{([^{}]*)\}\s*=\s*([A-Za-z_$][\w$]*)/g;

const PYTHON_NULL_ACCESS_PATTERN =
  /^AttributeError: 'NoneType' object has no attribute '([^']+)'(?: \(line \d+\))?$/;

const TYPESCRIPT_NULL_ACCESS_PATTERNS = [
  /^TypeError: Cannot read properties of (?:undefined|null) \(reading '([^']+)'\)$/,
  /^TypeError: Cannot destructure property '([^']+)' of '[^']+' as it is (?:undefined|null)\.$/,
];

type ScanFrame =
  | {
      kind: "string";
      quote: string;
      interpolated: boolean;
      multiline: boolean;
    }
  | { kind: "expression"; braceDepth: number };

/**
 * Blanks comments and string text in one linear pass, keeping the
 * expressions inside template literals and Python f-strings, so that
 * `ctx.trace` mentioned in prose is ignored and `${ctx.trace}` is not.
 */
function stripNonCode(source: string, language: CodeEvalSourceLanguage) {
  const python = language === "PYTHON";
  const frames: ScanFrame[] = [];
  let code = "";
  let i = 0;

  while (i < source.length) {
    const char = source[i]!;
    const frame = frames[frames.length - 1];

    if (frame?.kind === "string") {
      if (char === "\\") {
        i += 2;
      } else if (source.startsWith(frame.quote, i)) {
        frames.pop();
        i += frame.quote.length;
      } else if (char === "\n" && !frame.multiline) {
        frames.pop();
        i += 1;
      } else if (
        frame.interpolated &&
        (python
          ? char === "{" && source[i + 1] !== "{"
          : char === "$" && source[i + 1] === "{")
      ) {
        frames.push({ kind: "expression", braceDepth: 0 });
        code += " ";
        i += python ? 1 : 2;
      } else if (python && char === "{" && source[i + 1] === "{") {
        i += 2;
      } else {
        i += 1;
      }
      continue;
    }

    if (frame?.kind === "expression") {
      if (char === "}" && frame.braceDepth === 0) {
        frames.pop();
        i += 1;
        continue;
      }
      if (char === "{") frame.braceDepth += 1;
      if (char === "}") frame.braceDepth -= 1;
    }

    if (python ? char === "#" : source.startsWith("//", i)) {
      while (i < source.length && source[i] !== "\n") i += 1;
      continue;
    }
    if (!python && source.startsWith("/*", i)) {
      const end = source.indexOf("*/", i + 2);
      i = end === -1 ? source.length : end + 2;
      continue;
    }
    if (char === '"' || char === "'" || (!python && char === "`")) {
      const triple = python && source.startsWith(char.repeat(3), i);
      const quote = triple ? char.repeat(3) : char;
      const prefix = python ? source.slice(Math.max(0, i - 2), i) : "";
      frames.push({
        kind: "string",
        quote,
        interpolated: python ? /[fF]/.test(prefix) : char === "`",
        multiline: triple || char === "`",
      });
      code += " ";
      i += quote.length;
      continue;
    }

    code += char;
    i += 1;
  }
  return code;
}

function scanCodeEvalContextReads(
  source: string,
  language: CodeEvalSourceLanguage,
) {
  const code = stripNonCode(source, language);
  const parameter =
    EVALUATE_PARAMETER_PATTERN.exec(code)?.[1] ?? DEFAULT_CONTEXT_PARAMETER;
  const fieldsRead = new Set<string>();
  for (const [, object, field] of code.matchAll(
    CONTEXT_MEMBER_ACCESS_PATTERN,
  )) {
    if (object === parameter && field) fieldsRead.add(field);
  }
  if (language === "TYPESCRIPT") {
    for (const [, pattern, object] of code.matchAll(DESTRUCTURING_PATTERN)) {
      if (object !== parameter || !pattern) continue;
      for (const entry of pattern.split(",")) {
        const field = entry.split(":")[0]?.trim();
        if (field) fieldsRead.add(field);
      }
    }
  }
  return {
    observation: fieldsRead.has("observation"),
    trace: fieldsRead.has("trace"),
    branchesOnTarget: TARGET_TYPE_FIELDS.some((field) => fieldsRead.has(field)),
  };
}

/**
 * Warns when the evaluator reads the context the target does not provide and
 * shows no sign of handling the target it gets.
 */
export function getCodeEvaluatorTargetWarning(params: {
  sourceCode: string;
  language: CodeEvalSourceLanguage;
  targetObject: string;
}): string | null {
  const reads = scanCodeEvalContextReads(params.sourceCode, params.language);
  if (reads.branchesOnTarget) return null;
  if (params.targetObject === TopicsTargetObject) {
    return reads.observation && !reads.trace
      ? "This evaluator reads ctx.observation, which traces do not provide. It will fail on every trace unless it reads ctx.trace."
      : null;
  }
  return reads.trace && !reads.observation
    ? "This evaluator reads ctx.trace, which observations do not provide. It will fail on every run unless it reads ctx.observation."
    : null;
}

function isNullishContextRead(params: {
  message: string;
  language: CodeEvalSourceLanguage;
  missing: CodeEvalContextKey;
}): boolean {
  const patterns =
    params.language === "PYTHON"
      ? [PYTHON_NULL_ACCESS_PATTERN]
      : TYPESCRIPT_NULL_ACCESS_PATTERNS;
  return patterns.some((pattern) => {
    const field = pattern.exec(params.message)?.[1];
    return (
      field !== undefined &&
      UNAVAILABLE_CONTEXT_FIELDS[params.missing].includes(field)
    );
  });
}

/**
 * Explains a runner crash caused by reading the context the rule target does
 * not provide. Returns null unless the source reads only that context, as in
 * `getCodeEvaluatorTargetWarning`, and the message is the runtime's own
 * null-access error, so any other error stays as it is. The original error is
 * appended because the match is a heuristic.
 */
export function explainCodeEvalTargetMismatchError(params: {
  sourceCode: string;
  language: CodeEvalSourceLanguage;
  targetType: CodeEvalContextKey;
  message: string;
}): string | null {
  const missing = params.targetType === "trace" ? "observation" : "trace";
  const reads = scanCodeEvalContextReads(params.sourceCode, params.language);
  if (!reads[missing] || reads[params.targetType] || reads.branchesOnTarget) {
    return null;
  }
  if (
    !isNullishContextRead({
      message: params.message,
      language: params.language,
      missing,
    })
  ) {
    return null;
  }
  return `${MISSING_CONTEXT_HINT[missing]} Original error: ${params.message}`;
}
