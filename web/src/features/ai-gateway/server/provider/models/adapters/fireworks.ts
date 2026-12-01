import { z } from "zod/v4";

import {
  type GatewayApiFormat,
  getGatewayProviderDefinition,
} from "@/src/features/ai-gateway/server/provider/registry";
import { requestJson, standardHttpError } from "./shared";
import type {
  GatewayModelCatalogEntry,
  ModelDiscoveryAdapter,
  ModelDiscoveryError,
} from "../types";

const UNKNOWN_CREATED_AT = new Date(0).toISOString();
const PAGE_SIZE = "200";
const MAX_PAGES = 20;
const SERVERLESS_FILTER = "supports_serverless=true";

const CHAT_API_FORMATS: readonly GatewayApiFormat[] = [
  "openai.responses",
  "openai.chat-completions",
  "anthropic.messages",
];
const EMBEDDING_API_FORMATS: readonly GatewayApiFormat[] = [
  "openai.embeddings",
];

// API contract: `GET /v1/accounts/{account_id}/models` in
// https://docs.fireworks.ai/api-reference/list-models
const responseSchema = z.object({
  models: z.array(z.unknown()).optional().default([]),
  nextPageToken: z.string().nullish(),
});

// `google.type.Date`; zero fields denote an omitted component, so only a full
// calendar date schedules a shutdown.
const deprecationDateSchema = z
  .object({
    year: z.number().int().min(1).max(9999),
    month: z.number().int().min(1).max(12),
    day: z.number().int().min(1).max(31),
  })
  .nullish()
  .catch(null);

const modelSchema = z.object({
  name: z.string().min(1),
  displayName: z.string().nullish().catch(null),
  createTime: z.string().nullish().catch(null),
  state: z.string().nullish().catch(null),
  kind: z.string().nullish().catch(null),
  conversationConfig: z.unknown().nullish().catch(null),
  deprecationDate: deprecationDateSchema,
});

// Lists Fireworks' public serverless models. Dedicated or account-owned models
// can still be added as custom models on the connection.
export const fireworksModelDiscoveryAdapter: ModelDiscoveryAdapter = {
  async fetchCatalog({ credential, extraHeaders, fetcher }) {
    const definition = getGatewayProviderDefinition("FIREWORKS");
    const headers = { ...extraHeaders, Authorization: `Bearer ${credential}` };
    const now = Date.now();
    const models: GatewayModelCatalogEntry[] = [];
    const expiries: number[] = [];
    let pageToken: string | undefined;

    for (let page = 0; page < MAX_PAGES; page += 1) {
      const pageResult = await fetchModelsPage({
        definition,
        headers,
        fetcher,
        pageToken,
      });
      if (!pageResult.success) return pageResult;

      for (const rawModel of pageResult.models) {
        const mapped = toCatalogEntry(rawModel, now);
        if (!mapped) continue;
        models.push(mapped.entry);
        if (mapped.expiresAt !== null) expiries.push(mapped.expiresAt);
      }

      if (!pageResult.nextPageToken) {
        return {
          success: true,
          models,
          expiresAt: expiries.length > 0 ? Math.min(...expiries) : undefined,
        };
      }
      pageToken = pageResult.nextPageToken;
    }

    return { success: false, error: "provider_error" };
  },
};

async function fetchModelsPage(params: {
  definition: ReturnType<typeof getGatewayProviderDefinition>;
  headers: Record<string, string>;
  fetcher: typeof fetch;
  pageToken: string | undefined;
}): Promise<ModelsPageResult> {
  const url = new URL(params.definition.modelsPath, params.definition.baseUrl);
  url.searchParams.set("filter", SERVERLESS_FILTER);
  url.searchParams.set("pageSize", PAGE_SIZE);
  if (params.pageToken) url.searchParams.set("pageToken", params.pageToken);

  const result = await requestJson({
    fetcher: params.fetcher,
    url,
    headers: params.headers,
  });
  if (!result.success) return result;

  const error = standardHttpError(result.response);
  if (error) return { success: false, error };

  const parsed = responseSchema.safeParse(result.value);
  if (!parsed.success) return { success: false, error: "provider_error" };

  return {
    success: true,
    models: parsed.data.models,
    nextPageToken: parsed.data.nextPageToken ?? undefined,
  };
}

function toCatalogEntry(
  rawEntry: unknown,
  now: number,
): { entry: GatewayModelCatalogEntry; expiresAt: number | null } | null {
  const model = modelSchema.safeParse(rawEntry);
  if (!model.success || model.data.state === "UPLOADING") return null;

  const apiFormats = getModelApiFormats(model.data);
  if (!apiFormats) return null;

  const expiresAt = parseDeprecationDate(model.data.deprecationDate);
  if (expiresAt !== null && expiresAt <= now) return null;

  return {
    entry: {
      id: model.data.name,
      provider: "FIREWORKS",
      canonicalSlug: model.data.name,
      displayName: model.data.displayName || model.data.name,
      createdAt: toCreatedAt(model.data.createTime),
      apiFormats: [...apiFormats],
    },
    expiresAt,
  };
}

function getModelApiFormats(
  model: FireworksModel,
): readonly GatewayApiFormat[] | null {
  if (model.kind === "EMBEDDING_MODEL") return EMBEDDING_API_FORMATS;
  if (
    model.kind !== "DRAFT_ADDON" &&
    model.conversationConfig !== null &&
    typeof model.conversationConfig === "object"
  ) {
    return CHAT_API_FORMATS;
  }
  return null;
}

function parseDeprecationDate(
  date: FireworksModel["deprecationDate"],
): number | null {
  if (!date) return null;
  const timestamp = Date.UTC(date.year, date.month - 1, date.day);
  const parsed = new Date(timestamp);
  if (
    parsed.getUTCFullYear() !== date.year ||
    parsed.getUTCMonth() !== date.month - 1 ||
    parsed.getUTCDate() !== date.day
  ) {
    return null;
  }
  return timestamp;
}

function toCreatedAt(createTime: string | null | undefined) {
  if (!createTime) return UNKNOWN_CREATED_AT;
  const timestamp = Date.parse(createTime);
  return Number.isNaN(timestamp)
    ? UNKNOWN_CREATED_AT
    : new Date(timestamp).toISOString();
}

type FireworksModel = z.infer<typeof modelSchema>;

type ModelsPageResult =
  | { success: true; models: unknown[]; nextPageToken: string | undefined }
  | { success: false; error: ModelDiscoveryError };
