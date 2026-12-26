import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { http, HttpResponse } from "msw";
import { providersApi } from "@/lib/api/providers";
import * as modelFetch from "@/lib/api/model-fetch";
import OpenCodeQuickImport from "@/components/providers/OpenCodeQuickImport";
import { AddProviderDialog } from "@/components/providers/AddProviderDialog";
import {
  emptyDraft,
  mergeDraft,
  parseQuickImport,
  quickProvider,
  validHeaders,
  httpUrl,
} from "@/components/providers/forms/helpers/openCodeQuickImport";
import { createTestQueryClient } from "../utils/testQueryClient";
import { server } from "../msw/server";

const example = {
  providerId: "青山-api",
  name: "青山 API",
  apiKey: "example-only",
  endpoint: "https://example.com/v1",
  model: "demo",
  apiFormat: "anthropic",
  headers: { "X-Test": "sample" },
  modelCatalogUrl: "https://example.com/catalog",
};

describe("OpenCode clipboard parsing", () => {
  it("defaults an unspecified protocol to OpenAI Responses", () => {
    expect(emptyDraft.format).toBe("openai_responses");
    expect(parseQuickImport(JSON.stringify({ name: "Demo" }))).toEqual({
      name: "Demo",
    });
  });

  it("selects the requested TOML provider and its credentials only", () => {
    expect(
      parseQuickImport(`model_provider = "SELECTED"
model = "demo"
[model_providers.other]
base_url = "https://other.test/"
experimental_bearer_token = "other"
[model_providers.selected]
name = "青山"
base_url = "https://example.com/v1"
experimental_bearer_token = "example-only"
model_catalog_url = "https://example.com/catalog"
wire_api = "responses"
http_headers = { X-Test = "sample" }`),
    ).toEqual({
      name: "青山",
      endpoint: example.endpoint,
      model: "demo",
      apiKey: example.apiKey,
      catalog: example.modelCatalogUrl,
      headers: example.headers,
      format: "openai_responses",
    });
  });

  it("extracts provider links, including percent-encoded keys and Chinese IDs", () => {
    const link =
      "ccswitch://v1/import?resource=provider&app=opencode&name=Demo&providerId=%E9%9D%92%E5%B1%B1-API&apiKey=test%2B%26%3D&apiFormat=openai_chat&enabled=true";
    expect(parseQuickImport(link)).toEqual({
      name: "Demo",
      providerId: "青山-api",
      apiKey: "test+&=",
      format: "openai_chat",
    });
    expect(
      parseQuickImport(link.replace("opencode", "codex")),
    ).not.toHaveProperty("providerId");
  });

  it("reads labelled text and unlabelled base URL / key pairs", () => {
    expect(
      parseQuickImport(
        "供应商：青山 API\n供应商标识：青山-API\n地址：https://example.com/v1\nAPI Key: example-only\n模型：demo\n接口格式: anthropic",
      ),
    ).toMatchObject({
      name: example.name,
      providerId: example.providerId,
      endpoint: example.endpoint,
      apiKey: example.apiKey,
      model: example.model,
      format: "anthropic",
    });
    expect(
      parseQuickImport("https://example.com/v1， sk-example-only"),
    ).toEqual({
      name: "example",
      endpoint: example.endpoint,
      apiKey: "sk-example-only",
    });
  });

  it.each([
    ["@opencode/ai/providers/openai-compatible/responses", "@ai-sdk/openai"],
    ["aisdk:@ai-sdk/openai", "@ai-sdk/openai"],
    ["@opencode/ai/providers/anthropic-compatible", "@ai-sdk/anthropic"],
    ["@opencode/ai/providers/openai-compatible", "@ai-sdk/openai-compatible"],
  ])("turns a single %s provider into an editable definition", (pkg, npm) => {
    const options = { baseURL: example.endpoint, apiKey: example.apiKey };
    const parsed = parseQuickImport(
      JSON.stringify({
        providers: {
          青山: {
            package: pkg,
            settings: options,
            headers: example.headers,
            models: { a: {}, b: {} },
          },
        },
      }),
    );
    const input = quickProvider({ ...emptyDraft, ...parsed }, true);
    expect(input.settingsConfig).toEqual({
      npm,
      options: { ...options, headers: example.headers },
      models: { a: { name: "a" }, b: { name: "b" } },
    });
    expect(input.providerKey).toBe("青山");
    expect(
      parseQuickImport(
        JSON.stringify({ provider: { 青山: input.settingsConfig } }),
      ),
    ).toMatchObject({
      apiKey: example.apiKey,
      model: "a, b",
      headers: example.headers,
    });
  });

  it("generates an ID for an empty key, de-duplicates models and discards old credentials when switching services", () => {
    const current = {
      ...emptyDraft,
      ...example,
      providerId: "",
      model: "a,b，a",
      catalog: example.modelCatalogUrl,
    };
    const provider = quickProvider(current, false);
    expect(provider.providerKey).toMatch(/^api-[a-f0-9]{32}$/);
    expect(Object.keys(provider.settingsConfig.models)).toEqual(["a", "b"]);
    expect(mergeDraft(current, { endpoint: "https://other.test" })).toEqual({
      ...emptyDraft,
      endpoint: "https://other.test",
    });
  });

  it.each([
    "",
    "hello",
    "ccswitch://v1/import?resource=mcp&name=a",
    '{"providers":{"a":{},"b":{}}}',
    '{"name":"bad","headers":{"Host":"override"}}',
    "[model_providers.x]\nbad = ",
    "a".repeat(262145),
  ])("ignores invalid or ambiguous clipboard input %#", (text) => {
    expect(parseQuickImport(text)).toBeUndefined();
  });

  it("does not reuse hidden headers for a second account on the same endpoint", () => {
    const draft = {
      ...emptyDraft,
      ...example,
      catalog: example.modelCatalogUrl,
    };
    const account = { endpoint: example.endpoint, apiKey: "replacement" };
    expect(mergeDraft(draft, account)).toEqual({ ...emptyDraft, ...account });
    expect(
      parseQuickImport("[model_providers.one]\n[model_providers.two]"),
    ).toBeUndefined();
  });

  it("rejects unsafe URLs and malformed headers", () => {
    for (const url of [
      "https://user:pass@example.com",
      "file:///tmp/example",
      "https://example.com/#foo",
      "https://example.com/\n",
    ])
      expect(httpUrl(url)).toBeUndefined();
    for (const headers of [
      { "X-Test": "one\ntwo" },
      { "X-Test": "1", "x-test": "2" },
      { "Content-Length": "0" },
      { "Bad name": "bad" },
    ])
      expect(validHeaders(headers)).toBe(false);
  });
});

function show(clipboard = Promise.resolve(JSON.stringify(example))) {
  const onSubmit = vi.fn().mockResolvedValue(undefined);
  const onClose = vi.fn();
  const client = createTestQueryClient();
  render(
    <QueryClientProvider client={client}>
      <OpenCodeQuickImport
        clipboard={clipboard}
        onSubmit={onSubmit}
        onClose={onClose}
      />
    </QueryClientProvider>,
  );
  return { onSubmit, onClose, client };
}

const submit = () =>
  fireEvent.click(screen.getByRole("button", { name: "deeplink.import" }));
const fetchList = () =>
  fireEvent.click(
    screen.getByRole("button", { name: "providerForm.fetchModels" }),
  );
afterEach(() => vi.restoreAllMocks());

describe("OpenCode inline quick import", () => {
  it("renders above the official picker and preserves the draft on back", async () => {
    const client = createTestQueryClient();
    const onSubmit = vi.fn();
    render(
      <QueryClientProvider client={client}>
        <AddProviderDialog
          open
          appId="opencode"
          onOpenChange={vi.fn()}
          onSubmit={onSubmit}
          quickImport={
            <OpenCodeQuickImport
              clipboard={Promise.resolve(JSON.stringify(example))}
              onSubmit={onSubmit}
              onClose={vi.fn()}
            />
          }
        />
      </QueryClientProvider>,
    );
    const name = await screen.findByDisplayValue(example.name);
    expect(
      screen.getByRole("region", { name: "opencode.quickImport.title" }),
    ).toContainElement(name);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    const search = await screen.findByLabelText(
      "providerPreset.searchAriaLabel",
    );
    expect(
      name.compareDocumentPosition(search) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(name).toHaveFocus();
    fireEvent.change(search, { target: { value: "TokenPlus" } });
    fireEvent.click(await screen.findByText("TokenPlus"));
    expect(name).not.toBeVisible();
    fireEvent.click(screen.getByLabelText("providerPreset.backToPick"));
    expect(name).toBeVisible();
    expect(name).toHaveValue(example.name);
    expect(onSubmit).not.toHaveBeenCalled();
  }, 15000);

  it("ignores the previous model list when the connection has changed", async () => {
    let finish!: (models: modelFetch.FetchedModel[]) => void;
    const response = new Promise<modelFetch.FetchedModel[]>((resolve) => {
      finish = resolve;
    });
    const fetch = vi
      .spyOn(modelFetch, "fetchModelsForConfig")
      .mockReturnValue(response);
    show();
    const url = await screen.findByDisplayValue(example.endpoint);
    fetchList();
    expect(fetch).toHaveBeenCalledOnce();
    fireEvent.change(url, { target: { value: "https://other.test/v1" } });
    await act(async () => {
      finish([{ id: "old", ownedBy: null }]);
      await response;
    });
    expect(screen.queryByRole("checkbox", { name: "old" })).toBeNull();
    expect(
      screen.getByRole("button", { name: "providerForm.fetchModels" }),
    ).toBeEnabled();
  });

  it("requires models for a live definition, but permits saving an unfinished entry to CCS", async () => {
    const { onSubmit } = show(
      Promise.resolve(JSON.stringify({ ...example, model: "" })),
    );
    await screen.findByDisplayValue(example.name);
    submit();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "opencode.modelsRequired",
    );
    fireEvent.click(screen.getByRole("switch"));
    submit();
    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({ addToLive: false }),
      ),
    );
  });

  it("only fetches on request and saves the selection and headers through native add", async () => {
    const calls: unknown[] = [];
    server.use(
      http.post(
        "http://tauri.local/fetch_models_for_config",
        async ({ request }) => {
          calls.push(await request.json());
          return HttpResponse.json([
            { id: "demo", ownedBy: null },
            { id: "demo2", ownedBy: null },
            { id: "demo2", ownedBy: null },
          ]);
        },
      ),
    );
    const { onSubmit, onClose, client } = show();
    const invalidate = vi.spyOn(client, "invalidateQueries");
    expect(await screen.findByDisplayValue(example.apiKey)).toHaveAttribute(
      "type",
      "password",
    );
    expect(onSubmit).not.toHaveBeenCalled();
    expect(calls).toHaveLength(0);
    fetchList();
    const second = await screen.findByRole("checkbox", { name: "demo2" });
    expect(calls).toEqual([
      expect.objectContaining({
        baseUrl: example.endpoint,
        modelsUrl: example.modelCatalogUrl,
        apiFormat: "anthropic-messages",
        requestHeaders: example.headers,
        sameOriginOnly: true,
      }),
    ]);
    fireEvent.click(second);
    fireEvent.click(
      screen.getByRole("button", { name: "providerForm.modelPicker.apply" }),
    );
    await screen.findByDisplayValue("demo, demo2");
    submit();
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(onSubmit).toHaveBeenCalledWith({
      name: example.name,
      providerKey: example.providerId,
      addToLive: true,
      settingsConfig: {
        npm: "@ai-sdk/anthropic",
        options: {
          baseURL: example.endpoint,
          apiKey: example.apiKey,
          headers: example.headers,
        },
        models: { demo: { name: "demo" }, demo2: { name: "demo2" } },
      },
    });
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: ["opencodeLiveProviderIds"],
    });
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: ["opencode", "runtime-models"],
    });
  });

  it.each(["saved", "live"])(
    "does not overwrite a duplicate in %s",
    async (source) => {
      if (source === "live")
        vi.spyOn(providersApi, "getOpenCodeLiveProviderIds").mockResolvedValue([
          example.providerId,
        ]);
      else
        vi.spyOn(providersApi, "getAll").mockResolvedValue({
          [example.providerId]: {
            id: example.providerId,
            name: "existing",
            settingsConfig: {},
          },
        });
      const { onSubmit, onClose } = show();
      await screen.findByDisplayValue(example.name);
      submit();
      expect(await screen.findByRole("alert")).toHaveTextContent(
        "opencode.providerKeyDuplicate",
      );
      expect(onSubmit).not.toHaveBeenCalled();
      expect(onClose).not.toHaveBeenCalled();
    },
  );

  it("handles delayed reads, clipboard denial and explicit paste without automatic submission", async () => {
    let resolve!: (text: string) => void;
    const { onSubmit } = show(
      new Promise<string>((done) => {
        resolve = done;
      }),
    );
    const input = screen.getByLabelText("deeplink.providerName");
    fireEvent.change(input, { target: { value: "manual" } });
    await act(async () => resolve(JSON.stringify(example)));
    expect(input).toHaveValue("manual");
    fireEvent.click(screen.getByText("opencode.quickImport.read"));
    await screen.findByRole("alert");
    fireEvent.paste(input, {
      clipboardData: { getData: () => JSON.stringify(example) },
    });
    await screen.findByDisplayValue(example.name);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("blocks cross-origin catalogs and clears the previous credentials on a host change", async () => {
    const { onSubmit } = show(
      Promise.resolve(
        JSON.stringify({
          ...example,
          modelCatalogUrl: "https://other.test/models",
        }),
      ),
    );
    const url = await screen.findByDisplayValue(example.endpoint);
    fetchList();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "opencode.quickImport.origin",
    );
    submit();
    expect(onSubmit).not.toHaveBeenCalled();
    fireEvent.change(url, { target: { value: "https://other.test/v1" } });
    expect(screen.getByLabelText("API Key")).toHaveValue("");
    expect(screen.queryByDisplayValue("sample")).toBeNull();
    expect(screen.getByLabelText("opencode.quickImport.catalog")).toHaveValue(
      "",
    );
  });

  it("keeps the dialog open on validation or save failure and permits a retry", async () => {
    const { onSubmit, onClose } = show();
    const id = await screen.findByDisplayValue(example.providerId);
    fireEvent.change(id, { target: { value: "a--b" } });
    submit();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "opencode.hanProviderKeyHint",
    );
    fireEvent.change(id, { target: { value: "青山-API" } });
    fireEvent.click(screen.getByRole("switch"));
    onSubmit.mockRejectedValueOnce(new Error("failed"));
    submit();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "settings.importFailed",
    );
    expect(onClose).not.toHaveBeenCalled();
    submit();
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(onSubmit).toHaveBeenLastCalledWith(
      expect.objectContaining({
        providerKey: example.providerId,
        addToLive: false,
      }),
    );
  });
});
