import { memo, useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { ClipboardPaste, Loader2, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { FullScreenPanel } from "@/components/common/FullScreenPanel";
import { ImeSafeInput } from "@/components/ui/ime-safe-input";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import {
  PresetIconBox,
  PresetRow,
  getVisiblePresetEntries,
} from "./forms/ProviderPresetSelector";
import {
  opencodeProviderPresets,
  type OpenCodeProviderPreset,
} from "@/config/opencodeProviderPresets";
import {
  presetGroup,
  presetDisplayName,
  presetDomain,
} from "./forms/presetGroups";
import { providersApi } from "@/lib/api/providers";
import {
  fetchModelsForConfig,
  showFetchModelsError,
  type FetchedModel,
} from "@/lib/api/model-fetch";
import ApiKeyInput from "./forms/ApiKeyInput";
import { FetchedModelPicker } from "./forms/FetchedModelPicker";
import { RequestHeadersEditor } from "./forms/RequestHeadersEditor";
import { OPENCODE_KEY } from "./forms/helpers/opencodeFormUtils";
import { findRequestHeaderValue } from "./forms/helpers/requestHeaders";
import {
  emptyDraft,
  formats,
  httpUrl,
  mergeDraft,
  modelIds,
  parseQuickImport,
  presetDraft,
  quickProvider,
  validHeaders,
  type ImportDraft,
} from "./forms/helpers/openCodeQuickImport";

interface Props {
  clipboard: Promise<string>;
  onSubmit: (provider: ReturnType<typeof quickProvider>) => Promise<void>;
  onClose: () => void;
}

const label = "block text-caption font-medium text-fg-1";

// Keep regional variants independently selectable without a second picker.
const presets = opencodeProviderPresets.flatMap((preset, index) => {
  if (
    presetGroup(preset) !== "thirdparty" ||
    preset.isCustomTemplate ||
    !presetDraft(preset, preset.name)
  )
    return [];
  return [{ id: String(index), preset }];
});

const ThirdPartyPresets = memo(function ThirdPartyPresets({
  selected,
  onSelect,
}: {
  selected?: OpenCodeProviderPreset;
  onSelect: (preset: OpenCodeProviderPreset) => void;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const matches = getVisiblePresetEntries(presets, { query, t });
  return (
    <section
      aria-labelledby="qi-presets"
      className="space-y-3 border-t border-border pt-4"
    >
      <div className="flex items-center gap-4">
        <h2
          id="qi-presets"
          className="shrink-0 text-body font-semibold text-fg-1"
        >
          {t("providerPreset.group.thirdparty")}{" "}
          <span className="ms-1 text-caption font-normal tabular-nums text-fg-3">
            {matches.length}
          </span>
        </h2>
        <div
          className="relative ms-auto w-full max-w-sm"
          data-unsaved-ignore=""
        >
          <Search
            className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-fg-3"
            strokeWidth={1.5}
          />
          <Input
            type="search"
            className="ps-9"
            value={query}
            placeholder={t("providerPreset.searchAriaLabel")}
            aria-label={t("providerPreset.searchAriaLabel")}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
      </div>
      <div
        className="grid grid-cols-2 gap-2 xl:grid-cols-3"
        data-unsaved-edit=""
      >
        {matches.map(({ id }) => {
          const preset = opencodeProviderPresets[Number(id)];
          return (
            <PresetRow
              key={id}
              icon={<PresetIconBox preset={preset} />}
              name={presetDisplayName(preset, t)}
              detail={presetDomain(preset)}
              selected={selected === preset}
              onClick={() => onSelect(preset)}
            />
          );
        })}
      </div>
      {!matches.length && (
        <p role="status" className="break-words text-caption text-fg-2">
          {t("providerPreset.noResults", { query: query.trim() })}
        </p>
      )}
    </section>
  );
});

export default function OpenCodeQuickImport({
  clipboard,
  onSubmit,
  onClose,
}: Props) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [draft, setDraft] = useState(emptyDraft);
  const [filled, setFilled] = useState(false);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [live, setLive] = useState(true);
  const [models, setModels] = useState<FetchedModel[]>([]);
  const [fetching, setFetching] = useState(false);
  const [selected, setSelected] = useState<OpenCodeProviderPreset>();
  const formRef = useRef<HTMLFieldSetElement>(null);
  const readId = useRef(0);
  const fetchId = useRef(0);
  const submitting = useRef(false);
  const ids = modelIds(draft.model);
  const headerCount = Object.keys(draft.headers).length;

  function resetModels() {
    fetchId.current++;
    setModels([]);
    setFetching(false);
  }

  function edit(change: Partial<ImportDraft>) {
    readId.current++;
    if (change.endpoint !== undefined || change.format) setSelected(undefined);
    setError("");
    if (
      change.endpoint !== undefined ||
      change.apiKey !== undefined ||
      change.format ||
      change.headers ||
      change.catalog !== undefined
    )
      resetModels();
    setDraft((prev) => ({ ...prev, ...change }));
  }

  const selectPreset = useCallback(
    (preset: OpenCodeProviderPreset) => {
      const next = presetDraft(preset, presetDisplayName(preset, t));
      if (!next || submitting.current) return;
      readId.current++;
      resetModels();
      setError("");
      setFilled(false);
      setSelected(preset);
      setDraft(next);
      formRef.current?.scrollIntoView?.({ block: "start" });
      formRef.current?.querySelector<HTMLInputElement>("#qi-key")?.focus();
    },
    [t],
  );

  async function fill(source: Promise<string>, initial = false) {
    const id = ++readId.current;
    const value = parseQuickImport(await source.catch(() => ""));
    if (id !== readId.current || submitting.current) return;
    if (!value) {
      if (!initial) setError(t("opencode.quickImport.noMatch"));
      return;
    }
    resetModels();
    setSelected(undefined);
    setDraft((prev) => mergeDraft(prev, value));
    setFilled(true);
    setError("");
  }

  useEffect(() => {
    void fill(clipboard, true);
    return () => {
      readId.current++;
      fetchId.current++;
    };
  }, [clipboard]);

  function connectionIssue() {
    const base = httpUrl(draft.endpoint.trim());
    if (!base) return t("providerForm.validation.urlInvalid");
    if (
      draft.catalog.trim() &&
      httpUrl(draft.catalog.trim())?.origin !== base.origin
    )
      return t("opencode.quickImport.origin");
    if (!validHeaders(draft.headers))
      return t("opencode.quickImport.badHeaders");
    if (!draft.apiKey.trim() && !headerCount)
      return t("providerForm.validation.apiKeyRequired");
    // Clipboard text is data. Do not import placeholders which read local secrets.
    if (
      [
        ...Object.values(draft.headers),
        draft.apiKey,
        draft.endpoint,
        draft.catalog,
        draft.name,
        draft.model,
      ].some((v) => /\{(?:env|file):|\$\{|[\r\n]/i.test(v))
    )
      return t("opencode.quickImport.noMatch");
    return "";
  }

  async function fetchModels() {
    const issue = connectionIssue();
    if (issue) return setError(issue);
    const id = ++fetchId.current;
    setError("");
    setFetching(true);
    try {
      const list = await fetchModelsForConfig(
        draft.endpoint.trim(),
        draft.apiKey.trim(),
        undefined,
        draft.catalog.trim() || undefined,
        findRequestHeaderValue(draft.headers, "user-agent"),
        {
          sameOriginOnly: true,
          apiFormat:
            draft.format === "anthropic" ? "anthropic-messages" : undefined,
          requestHeaders: draft.headers,
        },
      );
      if (id !== fetchId.current) return;
      setModels([...new Map(list.map((m) => [m.id, m])).values()]);
      if (!list.length) setError(t("providerForm.fetchModelsEmpty"));
    } catch (err) {
      if (id === fetchId.current) showFetchModelsError(err, t);
    } finally {
      if (id === fetchId.current) setFetching(false);
    }
  }

  async function save() {
    if (submitting.current) return;
    if (!draft.name.trim()) return setError(t("providerForm.fillSupplierName"));
    if (draft.providerId.trim() && !OPENCODE_KEY.test(draft.providerId.trim()))
      return setError(t("opencode.hanProviderKeyHint"));
    const issue = connectionIssue();
    if (issue) return setError(issue);
    if (live && !ids.length) return setError(t("opencode.modelsRequired"));
    readId.current++;
    submitting.current = true;
    setSaving(true);
    setError("");
    try {
      const input = quickProvider(draft, live, selected);
      // Re-read both sources at confirmation time, including providers added outside CCS.
      const [saved, current] = await Promise.all([
        providersApi.getAll("opencode"),
        providersApi.getOpenCodeLiveProviderIds(),
      ]);
      if (
        Object.prototype.hasOwnProperty.call(saved, input.providerKey) ||
        current.includes(input.providerKey)
      )
        return setError(t("opencode.providerKeyDuplicate"));
      await onSubmit(input);
      onClose();
      // The add mutation already refreshes the provider list, OMO and tray.
      void Promise.allSettled([
        client.invalidateQueries({ queryKey: ["opencodeLiveProviderIds"] }),
        client.invalidateQueries({ queryKey: ["opencode", "runtime-models"] }),
      ]);
    } catch (err) {
      setError(
        t(
          /opencode provider key .* already exists/i.test(String(err))
            ? "opencode.providerKeyDuplicate"
            : "settings.importFailed",
        ),
      );
    } finally {
      submitting.current = false;
      setSaving(false);
    }
  }

  return (
    <FullScreenPanel
      isOpen
      title={t("opencode.quickImport.title")}
      subtitle="OpenCode"
      trackUnsavedChanges
      onClose={() => {
        if (!submitting.current) onClose();
      }}
      actions={
        <Button
          type="button"
          variant="outline"
          size="compact"
          disabled={saving}
          onClick={() =>
            void fill(navigator.clipboard?.readText?.() ?? Promise.resolve(""))
          }
        >
          <ClipboardPaste className="size-3.5" />
          {t("opencode.quickImport.read")}
        </Button>
      }
      contentClassName="py-4"
      footer={
        <>
          <div className="me-auto flex items-center gap-2">
            <Switch
              size="sm"
              id="qi-live"
              checked={live}
              onCheckedChange={setLive}
              disabled={saving}
            />
            <label
              className="cursor-pointer text-caption text-fg-2"
              htmlFor="qi-live"
            >
              {t("deeplink.addToAppAfterImport", { app: "OpenCode" })}
            </label>
          </div>
          <Button variant="quiet" disabled={saving} onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button variant="solid" disabled={saving || fetching} onClick={save}>
            {saving && <Loader2 className="size-4 animate-spin" />}
            {t("deeplink.import")}
          </Button>
        </>
      }
    >
      <div
        className="mx-auto w-full max-w-5xl space-y-4"
        onPaste={(e) => {
          if (saving || !e.currentTarget.contains(e.target as Node)) return;
          const text = e.clipboardData.getData("text/plain");
          // Ordinary single-field paste still belongs to the focused input.
          if (
            e.target instanceof HTMLInputElement &&
            !/^\s*(?:ccswitch:|\{|\[model_providers\.)/i.test(text) &&
            !/[\r\n]/.test(text.trim())
          )
            return;
          e.preventDefault();
          void fill(Promise.resolve(text));
        }}
      >
        <fieldset
          ref={formRef}
          disabled={saving}
          className="min-w-0 space-y-3 scroll-mt-4"
        >
          <p className="text-caption text-fg-2" aria-live="polite">
            {filled
              ? t("opencode.quickImport.review")
              : t("opencode.quickImport.hint")}
          </p>
          <div className="grid grid-cols-1 gap-3 min-[480px]:grid-cols-2">
            <div className="space-y-1.5">
              <label className={label} htmlFor="qi-name">
                {t("deeplink.providerName")}
              </label>
              <ImeSafeInput
                id="qi-name"
                autoFocus
                value={draft.name}
                onValueChange={(name) => edit({ name })}
              />
            </div>
            <div className="space-y-1.5">
              <label className={label} htmlFor="qi-id">
                {t("opencode.providerKey")}
              </label>
              <ImeSafeInput
                id="qi-id"
                title={t("opencode.hanProviderKeyHint")}
                placeholder={t("opencode.quickImport.auto")}
                normalize={(v) => v.toLowerCase()}
                value={draft.providerId}
                onValueChange={(providerId) => edit({ providerId })}
              />
            </div>
          </div>
          <div className="grid grid-cols-1 gap-3 min-[480px]:grid-cols-[minmax(0,1fr)_14rem]">
            <div className="space-y-1.5">
              <label className={label} htmlFor="qi-url">
                {t("opencode.baseUrl")}
              </label>
              <Input
                id="qi-url"
                value={draft.endpoint}
                placeholder="https://api.example.com/v1"
                onChange={(e) => {
                  const endpoint = e.target.value;
                  const from = httpUrl(draft.endpoint.trim());
                  edit(
                    from && from.origin !== httpUrl(endpoint.trim())?.origin
                      ? { endpoint, apiKey: "", headers: {}, catalog: "" }
                      : { endpoint },
                  );
                }}
              />
            </div>
            <div className="min-w-0 space-y-1.5">
              <label className={label} htmlFor="qi-format">
                {t("deeplink.apiFormat")}
              </label>
              <Select
                disabled={saving}
                value={draft.format}
                onValueChange={(format) => {
                  if (format) edit({ format: format as ImportDraft["format"] });
                }}
              >
                <SelectTrigger id="qi-format">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {Object.entries(formats).map(([id, f]) => (
                    <SelectItem key={id} value={id}>
                      {f.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="grid grid-cols-2 items-end gap-3">
            <ApiKeyInput
              id="qi-key"
              value={draft.apiKey}
              onChange={(apiKey) => edit({ apiKey })}
            />
            <div className="min-w-0 space-y-1.5">
              <div className="flex items-center justify-between gap-1">
                <label className={label} htmlFor="qi-model">
                  {t("opencode.modelId")}
                </label>
                <FetchedModelPicker
                  models={models}
                  configuredModelIds={ids}
                  onFetch={fetchModels}
                  isFetching={fetching}
                  onApply={({ add, remove }) =>
                    edit({
                      model: [
                        ...ids.filter((id) => !remove.includes(id)),
                        ...add,
                      ].join(", "),
                    })
                  }
                />
              </div>
              <Input
                id="qi-model"
                placeholder={t("opencode.quickImport.models")}
                value={draft.model}
                onChange={(e) => edit({ model: e.target.value })}
              />
            </div>
          </div>
          <details className="space-y-3 pb-1">
            <summary className="cursor-pointer text-caption font-medium text-fg-2 hover:text-fg-1">
              {t("opencode.quickImport.catalog")} {draft.catalog && "✓"} ·{" "}
              {t("opencode.headers")} {headerCount > 0 && `(${headerCount})`}
            </summary>
            <div className="space-y-1.5">
              <label htmlFor="qi-catalog" className={label}>
                {t("opencode.quickImport.catalog")}
              </label>
              <Input
                id="qi-catalog"
                placeholder="https://api.example.com/v1/models"
                value={draft.catalog}
                onChange={(e) => edit({ catalog: e.target.value })}
              />
            </div>
            <RequestHeadersEditor
              headers={draft.headers}
              onHeadersChange={(headers) => edit({ headers })}
            />
          </details>
          {error && (
            <p role="alert" className="text-caption text-danger-text">
              {error}
            </p>
          )}
        </fieldset>
        <fieldset disabled={saving} className="min-w-0">
          <ThirdPartyPresets selected={selected} onSelect={selectPreset} />
        </fieldset>
      </div>
    </FullScreenPanel>
  );
}
