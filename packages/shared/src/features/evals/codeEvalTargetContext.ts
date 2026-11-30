/**
 * A code evaluator has no stored target. A trace rule hands it `ctx.trace`,
 * an observation or experiment rule hands it `ctx.observation`, and the other
 * context is missing. These helpers detect code that reads the missing one.
 * The scan is a heuristic, so callers must only warn or enrich an error with
 * it, never block on it.
 */

type CodeEvalSourceLanguage = "PYTHON" | "TYPESCRIPT";
type CodeEvalRuleTarget = "trace" | "observation";
type CodeEvalContextKey = "observation" | "trace";

const UNAVAILABLE_CONTEXT_FIELDS: Record<CodeEvalContextKey, string[]> = {
  observation: ["input", "output", "metadata", "toolCalls", "tool_calls"],
  trace: ["threads"],
};

const TARGET_TYPE_FIELDS = ["targetType", "target_type"];

const DEFAULT_CONTEXT_PARAMETER = "ctx";

const EVALUATE_PARAMETER_PATTERN =
  /(?:function\s+evaluate|def\s+evaluate|\bevaluate\s*=\s*(?:async\s*)?(?:function\s*)?)\s*\(\s*([A-Za-z_$][\w$]*)/;

const TYPESCRIPT_NON_CODE_PATTERN =
  /\/\*[\s\S]*?\*\/|\/\/[^\n]*|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g;

const PYTHON_NON_CODE_PATTERN =
  /"""[\s\S]*?"""|'''[\s\S]*?'''|#[^\n]*|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g;

const MISSING_CONTEXT_HINT: Record<CodeEvalContextKey, string> = {
  observation:
    "This evaluator reads ctx.observation, but it runs on a trace rule, where only ctx.trace is available. Read ctx.trace.threads, or attach the evaluator to an observation or experiment rule.",
  trace:
    "This evaluator reads ctx.trace, but it runs on an observation or experiment rule, where only ctx.observation is available. Read ctx.observation, or attach the evaluator to a trace rule.",
};

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function missingContextFor(ruleTarget: CodeEvalRuleTarget): CodeEvalContextKey {
  return ruleTarget === "trace" ? "observation" : "trace";
}

function scanCodeEvalContextReads(
  source: string,
  language: CodeEvalSourceLanguage,
) {
  const code = source.replace(
    language === "PYTHON"
      ? PYTHON_NON_CODE_PATTERN
      : TYPESCRIPT_NON_CODE_PATTERN,
    " ",
  );
  const parameter = escapeRegExp(
    EVALUATE_PARAMETER_PATTERN.exec(code)?.[1] ?? DEFAULT_CONTEXT_PARAMETER,
  );
  const reads = (field: string) =>
    new RegExp(`\\b${parameter}\\s*\\??\\.\\s*${field}\\b`).test(code) ||
    (language === "TYPESCRIPT" &&
      new RegExp(`\\{[^}]*\\b${field}\\b[^}]*\\}\\s*=\\s*${parameter}\\b`).test(
        code,
      ));
  return {
    observation: reads("observation"),
    trace: reads("trace"),
    branchesOnTarget: TARGET_TYPE_FIELDS.some(reads),
  };
}

/**
 * Warns when the evaluator reads the context its rule target does not
 * provide and shows no sign of handling the target it gets. Event and
 * experiment rules both count as "observation".
 */
export function getCodeEvaluatorTargetWarning(params: {
  sourceCode: string;
  language: CodeEvalSourceLanguage;
  ruleTarget: CodeEvalRuleTarget;
}): string | null {
  const missing = missingContextFor(params.ruleTarget);
  const reads = scanCodeEvalContextReads(params.sourceCode, params.language);
  if (!reads[missing] || reads[params.ruleTarget] || reads.branchesOnTarget) {
    return null;
  }
  return missing === "observation"
    ? "This evaluator reads ctx.observation, which trace rules do not provide. It will fail on every trace unless it reads ctx.trace."
    : "This evaluator reads ctx.trace, which observation and experiment rules do not provide. It will fail on every run unless it reads ctx.observation.";
}

function isNullishContextRead(params: {
  message: string;
  language: CodeEvalSourceLanguage;
  missing: CodeEvalContextKey;
}): boolean {
  const fields = UNAVAILABLE_CONTEXT_FIELDS[params.missing]
    .map(escapeRegExp)
    .join("|");
  if (params.language === "PYTHON") {
    return new RegExp(
      `^AttributeError: 'NoneType' object has no attribute '(${fields})'( \\(line \\d+\\))?$`,
    ).test(params.message);
  }
  return (
    new RegExp(
      `^TypeError: Cannot read properties of (undefined|null) \\(reading '(${fields})'\\)$`,
    ).test(params.message) ||
    new RegExp(
      `^TypeError: Cannot destructure property '(${fields})' of '.+' as it is (undefined|null)\\.$`,
    ).test(params.message)
  );
}

/**
 * Explains a runner crash caused by reading the context the rule target does
 * not provide. Returns null unless the source reads that context and the
 * message is the runtime's own null-access error, so any other error stays as
 * it is. The original error is appended because the match is a heuristic.
 */
export function explainCodeEvalTargetMismatchError(params: {
  sourceCode: string;
  language: CodeEvalSourceLanguage;
  ruleTarget: CodeEvalRuleTarget;
  message: string;
}): string | null {
  const missing = missingContextFor(params.ruleTarget);
  if (!scanCodeEvalContextReads(params.sourceCode, params.language)[missing]) {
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
