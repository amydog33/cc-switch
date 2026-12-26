import { parse as parseToml } from "smol-toml";
import { isPlainObject, isValidHttpHeaderName } from "@/lib/requestOverrides";
import { generateUUID } from "@/utils/uuid";
import { OPENCODE_DEFAULT_NPM } from "./opencodeFormUtils";
import type { OpenCodeProviderPreset } from "@/config/opencodeProviderPresets";

export const formats = {
  openai_chat: { label: "OpenAI Chat Completions", npm: OPENCODE_DEFAULT_NPM },
  openai_responses: { label: "OpenAI Responses", npm: "@ai-sdk/openai" },
  anthropic: { label: "Anthropic Messages", npm: "@ai-sdk/anthropic" },
} as const;

export interface ImportDraft {
  name: string;
  providerId: string;
  endpoint: string;
  apiKey: string;
  format: keyof typeof formats;
  model: string;
  catalog: string;
  headers: Record<string, string>;
}

export const emptyDraft: ImportDraft = {
  name: "",
  providerId: "",
  endpoint: "",
  apiKey: "",
  format: "openai_responses",
  model: "",
  catalog: "",
  headers: {},
};

export function httpUrl(text: string): URL | undefined {
  if (!/^https?:\/\//i.test(text) || /[\s\\#\u0000-\u001f\u007f]/.test(text))
    return;
  try {
    const url = new URL(text);
    if (!url.username && !url.password) return url;
  } catch {
    /* incomplete address */
  }
}

const blockedHeaders = new Set([
  "host",
  "content-length",
  "transfer-encoding",
  "connection",
  "proxy-authorization",
  "__proto__",
]);
export function validHeaders(value: unknown): value is Record<string, string> {
  if (!isPlainObject(value) || Object.keys(value).length > 64) return false;
  const names = new Set<string>();
  return Object.entries(value).every(([key, v]) => {
    const name = key.toLowerCase();
    if (
      key.length > 256 ||
      !isValidHttpHeaderName(key) ||
      blockedHeaders.has(name) ||
      names.has(name)
    )
      return false;
    names.add(name);
    return (
      typeof v === "string" && v.length <= 16384 && !/[^\x20-\x7e]/.test(v)
    );
  });
}

const record = (v: unknown): Record<string, unknown> =>
  isPlainObject(v) ? v : {};
const str = (...values: unknown[]) =>
  values
    .find((v): v is string => typeof v === "string" && !!v.trim())
    ?.trim() ?? "";

// Only extract the visible fields of one provider. Never execute a pasted link,
// load remote config, expand local file references or retain the source text.
function extract(
  obj: Record<string, unknown>,
): Partial<ImportDraft> | undefined {
  let provider = obj;
  let providerId = str(obj.providerId, obj.provider_id, obj.providerKey);
  const codex = record(obj.model_providers);
  if (Object.keys(codex).length) {
    const requested = str(obj.model_provider).toLowerCase();
    const keys = Object.keys(codex);
    const id =
      keys.find((k) => k.toLowerCase() === requested) ??
      (keys.length === 1 ? keys[0] : undefined);
    if (!id) return;
    provider = { name: id, ...record(codex[id]) };
  } else if (isPlainObject(obj.providers) || isPlainObject(obj.provider)) {
    const entries = [
      ...Object.entries(record(obj.provider)),
      ...Object.entries(record(obj.providers)),
    ];
    if (entries.length !== 1) return;
    providerId = entries[0][0];
    provider = record(entries[0][1]);
  }
  const options = record(provider.options ?? provider.settings);
  const {
    name,
    providerName,
    provider_name,
    baseURL,
    baseUrl,
    base_url,
    apiUrl,
    api_url,
    url,
    apiKey,
    api_key,
    key,
    token,
  } = provider;
  const data: Partial<ImportDraft> = {};
  const fields = {
    name: str(name, providerName, provider_name, providerId),
    providerId: providerId.toLowerCase(),
    endpoint: str(
      provider.endpoint,
      baseURL,
      baseUrl,
      base_url,
      apiUrl,
      api_url,
      url,
      options.baseURL,
    ),
    apiKey: str(
      apiKey,
      api_key,
      key,
      token,
      provider.experimental_bearer_token,
      options.apiKey,
    ),
    catalog: str(
      provider.model_catalog_url,
      provider.modelCatalogUrl,
      provider.modelsUrl,
      provider.catalogUrl,
    ),
    model: str(
      provider.model,
      provider.defaultModel,
      provider.default_model,
      Object.keys(record(provider.models)).join(", "),
      obj.model,
    ),
  };
  if (fields.endpoint && !httpUrl(fields.endpoint)) return;
  for (const [k, v] of Object.entries(fields)) {
    if (v) data[k as keyof typeof fields] = v;
  }
  const wire = str(
    provider.apiFormat,
    provider.api_format,
    provider.wire_api,
    provider.npm,
    provider.package,
  )
    .toLowerCase()
    .replace(/^aisdk:/, "");
  if (wire) {
    if (
      [
        "responses",
        "openai_responses",
        "@ai-sdk/openai",
        "@opencode/ai/providers/openai-compatible/responses",
      ].includes(wire)
    )
      data.format = "openai_responses";
    else if (
      [
        "anthropic",
        "anthropic-messages",
        "@ai-sdk/anthropic",
        "@opencode/ai/providers/anthropic-compatible",
      ].includes(wire)
    )
      data.format = "anthropic";
    else if (
      [
        "chat",
        "chat_completions",
        "openai_chat",
        OPENCODE_DEFAULT_NPM,
        "@opencode/ai/providers/openai-compatible",
      ].includes(wire)
    )
      data.format = "openai_chat";
    else return;
  }
  const headers = provider.http_headers ?? provider.headers ?? options.headers;
  if (headers !== undefined) {
    if (!validHeaders(headers)) return;
    data.headers = headers;
  }
  if (Object.keys(data).length) return data;
}

function labeledText(text: string) {
  const field = (names: string) =>
    text
      .match(
        new RegExp(
          `^[ \\t]*(?:${names})[ \\t]*[:：=][ \\t]*([^\\r\\n]+)`,
          "im",
        ),
      )?.[1]
      .trim()
      .replace(/^[`"']|[`"']$/g, "");
  const endpoint = str(
    field("base *url|endpoint|api *url|接口地址|服务地址|地址"),
    text.match(/https?:\/\/[^\s<>"'`]+/i)?.[0],
  ).replace(/[.,，。;；)\]}]+$/, "");
  return {
    endpoint,
    name: str(
      field("供应商名称|供应商|名称|provider *name|name"),
      httpUrl(endpoint)?.hostname.split(".")[0],
    ),
    providerId: field("供应商标识|provider[_ ]?(?:id|key)"),
    apiKey: str(
      field("api[ _]?key|密钥|令牌|token|key"),
      text.match(/\bsk-[A-Za-z0-9._-]{8,}\b/)?.[0],
    ),
    model: field("默认模型|模型|model"),
    apiFormat: field("api *format|接口格式|格式"),
  };
}

export function parseQuickImport(
  raw: string,
): Partial<ImportDraft> | undefined {
  const text = raw.trim();
  if (!text || text.length > 256 * 1024) return;
  try {
    if (/^ccswitch:/i.test(text)) {
      const link = new URL(text);
      const p = link.searchParams;
      if (
        link.host !== "v1" ||
        link.pathname !== "/import" ||
        (p.has("resource") && p.get("resource") !== "provider")
      )
        return;
      const data = extract(Object.fromEntries(p));
      if (data && p.has("app") && p.get("app") !== "opencode")
        delete data.providerId;
      return data;
    }
    if (text.startsWith("{")) return extract(record(JSON.parse(text)));
    if (/^\s*(?:\[model_providers[.\]]|model_providers\s*=)/m.test(text))
      return extract(parseToml(text));
    return extract(labeledText(text));
  } catch {
    return;
  }
}

export function mergeDraft(
  previous: ImportDraft,
  incoming: Partial<ImportDraft>,
): ImportDraft {
  // An address pasted on its own must not inherit another service's credentials.
  const replace =
    incoming.endpoint &&
    (incoming.endpoint !== previous.endpoint ||
      incoming.apiKey !== undefined ||
      incoming.headers !== undefined ||
      incoming.providerId !== undefined);
  return { ...(replace ? emptyDraft : previous), ...incoming };
}

export const modelIds = (text: string) => [
  ...new Set(
    text
      .split(/[,，\n]/)
      .map((x) => x.trim())
      .filter(Boolean),
  ),
];

export function presetDraft(
  preset: OpenCodeProviderPreset,
  name: string,
): ImportDraft | undefined {
  const { npm, options, models } = preset.settingsConfig;
  const format = (Object.keys(formats) as ImportDraft["format"][]).find(
    (key) => formats[key].npm === npm,
  );
  if (!format || !options.baseURL || !httpUrl(options.baseURL)) return;
  return {
    ...emptyDraft,
    name,
    format,
    endpoint: options.baseURL,
    model: Object.keys(models).join(", "),
    headers: { ...options.headers },
  };
}

export function quickProvider(
  draft: ImportDraft,
  addToLive: boolean,
  preset?: OpenCodeProviderPreset,
) {
  if (
    preset &&
    (preset.settingsConfig.options.baseURL !== draft.endpoint.trim() ||
      preset.settingsConfig.npm !== formats[draft.format].npm)
  )
    preset = undefined;
  const config = preset?.settingsConfig;
  const name = draft.name.trim();
  const slug =
    name
      .toLowerCase()
      .match(/[a-z0-9]+/g)
      ?.join("-") || "provider";
  return {
    name,
    ...(preset && {
      websiteUrl: preset.websiteUrl,
      category: preset.category,
      icon: preset.icon,
      iconColor: preset.iconColor,
    }),
    providerKey:
      draft.providerId.trim().toLowerCase() ||
      `${slug}-${generateUUID().replace(/-/g, "")}`,
    addToLive,
    settingsConfig: {
      npm: formats[draft.format].npm,
      options: {
        ...(config?.options.setCacheKey !== undefined && {
          setCacheKey: config.options.setCacheKey,
        }),
        baseURL: draft.endpoint.trim(),
        apiKey: draft.apiKey.trim(),
        ...(Object.keys(draft.headers).length
          ? { headers: draft.headers }
          : {}),
      },
      models: Object.fromEntries(
        modelIds(draft.model).map((id) => [
          id,
          config && Object.prototype.hasOwnProperty.call(config.models, id)
            ? config.models[id]
            : { name: id },
        ]),
      ),
    },
  };
}
