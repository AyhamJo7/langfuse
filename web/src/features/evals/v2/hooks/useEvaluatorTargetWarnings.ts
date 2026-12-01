import { EvalTemplateTypeEnum, TopicsTargetObject } from "@langfuse/shared";
import { useShallow } from "zustand/react/shallow";

import { findUnreadableAssignments } from "@/src/features/evals/v2/stores/createRuleSetupStore";
import { useRuleSetupStore } from "@/src/features/evals/v2/stores/RuleSetupStoreProvider";
import useProjectIdFromURL from "@/src/hooks/useProjectIdFromURL";
import { api } from "@/src/utils/api";

/** Warnings for attached evaluators that read data the target does not provide, keyed by evaluator id. */
export function useEvaluatorTargetWarnings(): Record<string, string> {
  const projectId = useProjectIdFromURL();
  const targetObject = useRuleSetupStore((state) => state.targetObject);
  const mappingWarnings = useRuleSetupStore(
    useShallow((state) =>
      Object.fromEntries(
        findUnreadableAssignments(state).map(({ evaluatorId, variables }) => [
          evaluatorId,
          mappingWarning(variables, state.targetObject === TopicsTargetObject),
        ]),
      ),
    ),
  );
  const codeEvaluatorIds = useRuleSetupStore(
    useShallow((state) =>
      state.assignments
        .filter(
          ({ evaluatorType }) => evaluatorType === EvalTemplateTypeEnum.CODE,
        )
        .map(({ evaluatorId }) => evaluatorId),
    ),
  );
  const codeWarnings = api.evalsV2.rules.codeEvaluatorTargetWarnings.useQuery(
    {
      projectId: projectId ?? "",
      targetObject,
      evaluatorIds: codeEvaluatorIds,
    },
    { enabled: Boolean(projectId) && codeEvaluatorIds.length > 0 },
  );

  return {
    ...mappingWarnings,
    ...Object.fromEntries(
      (codeWarnings.data ?? []).map(({ evaluatorId, message }) => [
        evaluatorId,
        message,
      ]),
    ),
  };
}

function mappingWarning(variables: string[], isTraceTranscript: boolean) {
  const names = variables.map((variable) => `{{${variable}}}`).join(", ");
  return isTraceTranscript
    ? `This mapping reads observation fields, which traces do not provide. Map ${names} to trace threads.`
    : `This mapping reads trace threads, which observations do not provide. Map ${names} to observation fields.`;
}
