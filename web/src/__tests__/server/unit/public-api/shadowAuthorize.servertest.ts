import { beforeEach, describe, expect, it, vi } from "vitest";

import { ForbiddenError, UnauthorizedError } from "@langfuse/shared";
import {
  OrganizationId,
  ProjectId,
  SystemRoleId,
  type ProjectAction,
} from "@langfuse/shared/rbac";

const { env } = vi.hoisted(() => ({
  env: { API_AUTH_MIGRATION: "enforce" as string },
}));

vi.mock("@/src/env.mjs", () => ({ env }));

import { shadowAuthorize } from "@/src/features/public-api/server/shadowAuth";
import {
  __dangerouslySkipAuthz,
  type ApiAction,
} from "@/src/features/public-api/server/enforceAuth";

import { type Prisma } from "@langfuse/shared/src/db";
import { authorizeProtectedLabelMutation } from "@/src/features/prompts/server/utils/authorizeProtectedLabelMutation";
import { type Policy } from "@/src/features/rbac/types";
import { type AuthorizationContext } from "@/src/features/auth/policy/types";

const PRJ = "prj_1";
const ORG = "org_1";

const allowPrompts: Policy = {
  id: "system/LEGACY_PROJECT_API_KEY:project",
  tenantId: OrganizationId(ORG),
  roleId: SystemRoleId("LEGACY_PROJECT_API_KEY"),
  actions: ["prompts:read"] as ProjectAction[] as never,
  resources: [ProjectId(PRJ)],
  effect: "ALLOW",
};

const authContext = (policies: Policy[]): AuthorizationContext => ({
  principal: {
    kind: "apiKey",
    apiKeyId: "key_1",
    userId: null,
    isInAppAgentKey: false,
    publicKey: "pk-lf-1",
    scope: "PROJECT",
    presentation: "privateKey",
    organizations: [],
    boundResource: { orgId: "org_1", projectId: PRJ },
  },
  policies: [policies],
});

const params = (action: ApiAction, ctx: AuthorizationContext | undefined) => ({
  ctx,
  action,
  resource: { projectId: PRJ },
});

describe("shadowAuthorize", () => {
  beforeEach(() => {
    env.API_AUTH_MIGRATION = "enforce";
  });

  it("denies when the context lacks the item's action", () => {
    const decision = shadowAuthorize(
      params("prompts:CUD", authContext([allowPrompts])),
    );
    expect(decision).toMatchObject({
      success: false,
      error: expect.any(ForbiddenError),
    });
  });

  it("allows when the context holds the item's action", () => {
    expect(
      shadowAuthorize(params("prompts:read", authContext([allowPrompts]))),
    ).toEqual({ success: true });
  });

  it("passes an ungated item", () => {
    expect(
      shadowAuthorize(params(__dangerouslySkipAuthz, authContext([]))),
    ).toEqual({
      success: true,
    });
  });

  it("denies a gated item without context", () => {
    expect(shadowAuthorize(params("prompts:CUD", undefined))).toMatchObject({
      success: false,
      error: expect.any(UnauthorizedError),
    });
  });

  it("allows an explicit opt-out without context", () => {
    expect(shadowAuthorize(params(__dangerouslySkipAuthz, undefined))).toEqual({
      success: true,
    });
  });

  it.each(["legacy", "shadow"])(
    "enforces the policy decision in %s",
    (mode) => {
      env.API_AUTH_MIGRATION = mode;
      expect(
        shadowAuthorize(params("prompts:CUD", authContext([allowPrompts]))),
      ).toMatchObject({ success: false, error: expect.any(ForbiddenError) });
      expect(shadowAuthorize(params("prompts:CUD", undefined))).toMatchObject({
        success: false,
        error: expect.any(UnauthorizedError),
      });
    },
  );
});

describe("authorizeProtectedLabelMutation", () => {
  const setup = () => {
    const findApiKey = vi.fn().mockResolvedValue({
      isInAppAgentKey: true,
      createdByUserId: "missing-user",
    });
    return {
      findApiKey,
      params: {
        prisma: {
          promptProtectedLabels: {
            findMany: vi.fn().mockResolvedValue([{ label: "production" }]),
          },
          apiKey: { findUnique: findApiKey },
          user: { findUnique: vi.fn().mockResolvedValue(null) },
        } as unknown as Prisma.TransactionClient,
        context: {
          projectId: PRJ,
          orgId: ORG,
          apiKeyId: "key_1",
          accessLevel: "project" as const,
        },
        ctx: authContext([
          { ...allowPrompts, actions: ["promptProtectedLabels:CUD"] },
        ]),
        labelsToCheck: ["production"],
        forbiddenErrorMessage: "Cannot change protected labels",
      },
    };
  };

  it("denies an in-app agent key whose creator cannot change protected labels", async () => {
    const { params } = setup();
    await expect(authorizeProtectedLabelMutation(params)).rejects.toMatchObject(
      {
        httpCode: 403,
        message:
          "Cannot change protected labels\n\n Protected labels are: production",
      },
    );
  });

  it("allows an ordinary key with the permission", async () => {
    const { params, findApiKey } = setup();
    findApiKey.mockResolvedValueOnce({ isInAppAgentKey: false });
    await expect(
      authorizeProtectedLabelMutation(params),
    ).resolves.toBeUndefined();
  });

  it("denies a key without the permission before creator lookups", async () => {
    const { params, findApiKey } = setup();
    await expect(
      authorizeProtectedLabelMutation({ ...params, ctx: authContext([]) }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    expect(findApiKey).not.toHaveBeenCalled();
  });

  it("propagates creator lookup failures", async () => {
    const { params, findApiKey } = setup();
    const error = new Error("database unavailable");
    findApiKey.mockRejectedValueOnce(error);
    await expect(authorizeProtectedLabelMutation(params)).rejects.toBe(error);
  });
});
