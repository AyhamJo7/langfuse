import { describe, expect, it } from "vitest";
import {
  CodeEvalDispatcherError,
  CodeEvalDispatcherErrorCodes,
  type CodeEvalPayload,
  type CodeEvalRuntimeLanguage,
} from "./codeEvalDispatcherTypes";
import { runCodeBasedEvaluationDispatch } from "./codeEvalExecution";

const OLD_RUNNER_MESSAGE =
  "This code evaluator runtime does not support trace evaluators. Update the code eval runners.";

async function userCodeErrorMessage(
  language: CodeEvalRuntimeLanguage,
  targetType: CodeEvalPayload["targetType"],
  runnerMessage: string,
  sourceCode = "",
) {
  const outcome = await runCodeBasedEvaluationDispatch({
    dispatcher: {
      name: "test",
      dispatch: async () => {
        throw new CodeEvalDispatcherError(runnerMessage, {
          code: CodeEvalDispatcherErrorCodes.USER_CODE_ERROR,
        });
      },
    },
    organizationId: "org-1",
    projectId: "project-1",
    executionTraceId: "trace-1",
    jobExecutionId: "job-1",
    evaluator: { id: "evaluator-1" },
    version: { sourceCode, sourceCodeLanguage: language },
    targetType,
    extractedVariables: [],
    traceName: "test",
    metadata: {},
  });
  return outcome.success ? null : outcome.error.message;
}

describe("runCodeBasedEvaluationDispatch", () => {
  it("explains an old Python runner's missing trace context on trace runs only", async () => {
    const missingTrace =
      "AttributeError: 'EvaluationContext' object has no attribute 'trace' (line 2)";
    const missingTargetType =
      "AttributeError: 'EvaluationContext' object has no attribute 'target_type'";

    expect(await userCodeErrorMessage("PYTHON", "trace", missingTrace)).toBe(
      OLD_RUNNER_MESSAGE,
    );
    expect(
      await userCodeErrorMessage("PYTHON", "trace", missingTargetType),
    ).toBe(OLD_RUNNER_MESSAGE);
    expect(
      await userCodeErrorMessage("PYTHON", "observation", missingTrace),
    ).toBe(missingTrace);
    expect(
      await userCodeErrorMessage("TYPESCRIPT", "trace", missingTrace),
    ).toBe(missingTrace);
  });
  it("explains a crash on the context the rule target does not provide and keeps the original error", async () => {
    const traceRuleMessage = (
      language: CodeEvalRuntimeLanguage,
      message: string,
    ) =>
      userCodeErrorMessage(
        language,
        "trace",
        message,
        "function evaluate(ctx) { return ctx.observation.input; }\ndef evaluate(ctx): return ctx.observation.input",
      );
    const observationRuleMessage = (message: string) =>
      userCodeErrorMessage(
        "TYPESCRIPT",
        "observation",
        message,
        "function evaluate(ctx) { return ctx.trace.threads; }",
      );

    const pythonCrash =
      "AttributeError: 'NoneType' object has no attribute 'input' (line 3)";
    expect(await traceRuleMessage("PYTHON", pythonCrash)).toBe(
      `This evaluator reads ctx.observation, but it runs on a trace rule, where only ctx.trace is available. Read ctx.trace.threads, or attach the evaluator to an observation or experiment rule. Original error: ${pythonCrash}`,
    );
    const traceRuleHint =
      "This evaluator reads ctx.observation, but it runs on a trace rule, where only ctx.trace is available. Read ctx.trace.threads, or attach the evaluator to an observation or experiment rule.";
    for (const crash of [
      "TypeError: Cannot read properties of undefined (reading 'input')",
      "TypeError: Cannot read properties of undefined (reading 'toolCalls')",
      "TypeError: Cannot destructure property 'input' of 'ctx.observation' as it is undefined.",
    ]) {
      expect(await traceRuleMessage("TYPESCRIPT", crash)).toBe(
        `${traceRuleHint} Original error: ${crash}`,
      );
    }
    expect(
      await observationRuleMessage(
        "TypeError: Cannot read properties of undefined (reading 'threads')",
      ),
    ).toBe(
      "This evaluator reads ctx.trace, but it runs on an observation or experiment rule, where only ctx.observation is available. Read ctx.observation, or attach the evaluator to a trace rule. Original error: TypeError: Cannot read properties of undefined (reading 'threads')",
    );

    const unrelated =
      "TypeError: Cannot read properties of undefined (reading 'foo')";
    expect(await traceRuleMessage("TYPESCRIPT", unrelated)).toBe(unrelated);
    expect(
      await userCodeErrorMessage(
        "TYPESCRIPT",
        "trace",
        "TypeError: Cannot read properties of undefined (reading 'input')",
        "function evaluate(ctx) { return ctx.trace.threads[0].input; }",
      ),
    ).toBe("TypeError: Cannot read properties of undefined (reading 'input')");
    for (const sourceCode of [
      "function evaluate(ctx) { return ctx.trace ? ctx.trace.threads[0].input : ctx.observation.input; }",
      'function evaluate(ctx) { return ctx.targetType === "trace" ? ctx.foo.input : ctx.observation.input; }',
    ]) {
      expect(
        await userCodeErrorMessage(
          "TYPESCRIPT",
          "trace",
          "TypeError: Cannot read properties of undefined (reading 'input')",
          sourceCode,
        ),
      ).toBe(
        "TypeError: Cannot read properties of undefined (reading 'input')",
      );
    }
  });
});
