import { useEffect, useRef, useState } from "react";
import {
  ConfigError, readProxyNodeSettings, recognizeProxyNodeCountry, saveProxyNodeInfo, saveProxyNodeSettings,
} from "@/api/configClient";
import type { Notify } from "@/shared/types";
import { useProxyNodeSource } from "./useProxyNodeSource";
import { LatestRequestController } from "@/shared/requestLifecycle";
import type { useProxyRuntime } from "./useProxyRuntime";
import { proxyIdentityKey, type AvailableProxyNode } from "./proxyMergeSettings";
import {
  formatProxyCountry, proxyAddress, proxyCardDisplayLabel, proxyCountryLabel,
  proxyNodeInfoTarget, type ProxyCardModel,
} from "./proxyLogic";
import {
  afterMemberRename, renameDraftIssue, type RenameDraft,
  commitProxyRegionDrafts, EMPTY_PROXY_NODE_SETTINGS, manualProxyRegion, ProxyNodeInfoSaveGuard,
  proxyRegionDraftValue, previewAutomaticProxyRegion, type ProxyRegionDrafts,
} from "./proxyNodeInfo";
import { ProxyNodeInfoLifecycleHost } from "./proxyNodeInfoLifecycle";

type Member = AvailableProxyNode & { key: string };
type Preview = { id: string; label: string; version: number; server: string };

// Retain only unsaved edits in this tab while the user applies a configuration.
type RegionEdit = { value: string | null; configName?: string; server: string | null };
const retained = new Map<string, { draft?: RenameDraft; region?: RegionEdit }>();

export function useProxyNodeInfo(nodes: AvailableProxyNode[], runtime: ReturnType<typeof useProxyRuntime>,
  notify: Notify, refreshMerge: () => void) {
  const { addresses, data, providerByNode, ambiguousProviderNodes, nodesState } = runtime;
  const [settings, setSettings] = useState(EMPTY_PROXY_NODE_SETTINGS);
  const [session, setSession] = useState<{ label: string; members: Member[] } | null>(null);
  const [key, setKey] = useState("");
  const [names, setNames] = useState<Record<string, RenameDraft>>({});
  const [regionEdits, setRegionEdits] = useState<Record<string, RegionEdit>>({});
  const [previews, setPreviews] = useState<Record<string, Preview>>({});
  const drafts = Object.keys(previews).reduce<ProxyRegionDrafts>(previewAutomaticProxyRegion,
    Object.fromEntries(Object.entries(regionEdits).map(([id, edit]) => [id, edit.value])));
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [recognizing, setRecognizing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lifecycleHost = useRef(new ProxyNodeInfoLifecycleHost()).current;
  const saveGuard = useRef(new ProxyNodeInfoSaveGuard()).current;
  const recognition = useRef(new LatestRequestController()).current;
  const savingRequest = useRef(new LatestRequestController()).current;

  const resolve = (name: string) => nodesState === "ready"
    ? proxyNodeInfoTarget(data, name, providerByNode, nodes, ambiguousProviderNodes) : null;
  const members = session?.members ?? [];
  const selected = members.find(member => member.key === key);
  const confirmed = (member: Member) => {
    const current = resolve(member.name);
    return current && current.name === member.name && proxyIdentityKey(current) === member.key;
  };
  const valid = Boolean(selected && confirmed(selected));
  const serverFor = (member: Member) => proxyAddress(member.name, member.provider, addresses);
  const server = selected && valid ? serverFor(selected) : null;
  const source = useProxyNodeSource(selected, server, addresses, session);
  const name = names[key]?.value ?? selected?.name ?? "";
  const renaming = Boolean(selected && name.trim() !== selected.name);
  const invalidName = renaming && (!name.trim() || /[,\r\n\0]/.test(name)) ? "请输入有效的节点名称，名称中不能有逗号"
    : renaming && Object.hasOwn(data, name.trim()) ? "已有同名节点或代理组，请换一个名称" : null;
  const automatic = proxyCountryLabel(server, addresses);
  const region = selected && (valid || Object.hasOwn(drafts, key))
    ? proxyRegionDraftValue(drafts, settings, selected, previews[key]?.label ?? automatic) : "";
  const regionChanges = members.filter(member => {
    if (!Object.hasOwn(drafts, member.key)) return false;
    const original = manualProxyRegion(settings, member);
    const next = drafts[member.key]?.trim() || null;
    return next !== original || Boolean(previews[member.key]);
  });
  const changed = members.filter(member => names[member.key] || regionChanges.includes(member));
  const regionIssue = (member: Member) => {
    const edit = regionEdits[member.key];
    if (!edit) return null;
    if (edit.configName !== addresses.source?.name) return edit.configName
      ? "地区草稿属于 " + edit.configName + "，请切回原配置核对" : "无法确认地区草稿的原配置";
    return edit.server !== serverFor(member) ? "节点地址已变化，请核对地区草稿" : null;
  };
  const stale = changed.some(member => {
    const preview = previews[member.key];
    return !confirmed(member) || (!renaming && regionIssue(member))
      || (preview && (preview.server !== serverFor(member) || preview.version !== addresses.source?.loadVersion));
  });
  const draft = names[key];
  const nameBinding = draft?.origin ?? source.target;
  const issue = draft && loaded ? renameDraftIssue(draft, source.target, addresses.source?.name,
    addresses.source?.loadVersion, settings.version) : null;
  const regionError = selected && regionIssue(selected);
  const editable = loaded && valid && !saving && !issue && !regionError;
  const confirmVersion = issue?.canConfirm && draft && selected && valid && source.target && !regionError
    ? () => saveGuard.edit(() => {
      setError(null);
      setNames({ ...names, [key]: { ...draft, expected: { ...draft.expected, expectedVersion: settings.version } } });
    }) : null;
  const hasNames = Object.keys(names).length > 0;
  const nameEditable = editable && Boolean(source.target) && !previews[key] && !recognizing;
  const canSave = editable && !recognizing && !stale && !invalidName &&
    (hasNames ? renaming && nameEditable : regionChanges.length > 0);

  useEffect(() => {
    const { lifecycle, cleanup } = lifecycleHost.setup();
    const request = lifecycle.beginSettings()!;
    void readProxyNodeSettings(request.signal).then(next => {
      if (request.isCurrent()) setSettings(next);
    }).catch(() => undefined).finally(() => request.finish());
    return () => { cleanup(); recognition.cancel(); savingRequest.cancel(); };
  }, [lifecycleHost, recognition, savingRequest]);

  function cancelRecognition() {
    recognition.cancel();
    setRecognizing(false);
  }
  useEffect(() => {
    recognition.cancel();
    setRecognizing(false);
  }, [addresses.source?.loadVersion, server, valid, recognition]);

  function reload(identity = key) {
    const lifecycle = lifecycleHost.current();
    if (!lifecycle) return;
    const generation = lifecycle.openSession(identity);
    setSession(current => current && { ...current });
    const request = lifecycle.beginSettings(generation)!;
    setLoaded(false);
    setError(null);
    void readProxyNodeSettings(request.signal).then(next => {
      if (!request.isCurrent()) return;
      setSettings(next);
      setLoaded(true);
    }).catch(() => {
      if (request.isCurrent()) setError("地区读取失败，草稿已保留");
    }).finally(() => request.finish());
  }

  function show(name: string, card?: ProxyCardModel) {
    saveGuard.edit(() => {
      const entries = card?.members ?? [{ name, protocol: String(data[name]?.type || "未知") }];
      const members = entries.map(({ name, protocol }) => {
        const identity = { name, provider: providerByNode[name] || "" };
        return { ...identity, protocol, key: proxyIdentityKey(identity) };
      });
      const current = members.find(member => member.name === name);
      if (!current) return;
      cancelRecognition();
      const pending: Record<string, RenameDraft> = {};
      const regions: Record<string, RegionEdit> = {};
      for (const member of members) {
        const edit = retained.get(member.key);
        if (!edit) continue;
        if (edit.draft) pending[member.key] = edit.draft;
        if (edit.region !== undefined) regions[member.key] = edit.region;
      }
      setRegionEdits(regions);
      setNames(pending);
      setPreviews({});
      setSession({ label: card ? proxyCardDisplayLabel(card, name) : name, members });
      setKey(current.key);
      reload(current.key);
    });
  }

  useEffect(() => {
    for (const member of session?.members ?? []) {
      const draft = names[member.key];
      const region = previews[member.key] ? undefined : regionEdits[member.key];
      if (draft || region) retained.set(member.key, { draft, region });
      else retained.delete(member.key);
    }
  }, [session, names, regionEdits, previews]);

  function close(discard = false) {
    saveGuard.edit(() => {
      cancelRecognition();
      if (discard) for (const member of members) retained.delete(member.key);
      lifecycleHost.current()?.closeSession();
      setSession(null);
      setRegionEdits({});
      setNames({});
      setPreviews({});
    });
  }

  function selectMember(next: string) {
    if (!members.some(member => member.key === next) || next === key) return;
    saveGuard.edit(() => {
      cancelRecognition();
      lifecycleHost.current()?.selectIdentity(next);
      setKey(next);
      if (loaded) setError(null);
    });
  }

  function setName(value: string) {
    const target = source.target;
    if (!nameEditable || !target) return;
    saveGuard.edit(() => {
      setError(null);
      const next = { ...names };
      if (value.trim() === selected?.name) delete next[key];
      else {
        const binding = { ...target, expectedVersion: settings.version };
        next[key] = draft ? { ...draft, value } : { value, origin: binding, expected: binding };
      }
      setNames(next);
    });
  }

  function changeRegion(value: string | null) {
    if (!editable || !selected) return;
    saveGuard.edit(() => {
      cancelRecognition();
      setError(null);
      const next = { ...previews };
      delete next[key];
      setPreviews(next);
      const original = manualProxyRegion(settings, selected);
      const edited = { ...regionEdits, [key]: { value, configName: addresses.source?.name, server } };
      if (value === original || (!original && value === automatic)) delete edited[key];
      setRegionEdits(edited);
    });
  }

  async function recognizeIpApi() {
    if (renaming || !editable || !selected || recognizing || !addresses.source || !server) return;
    const version = addresses.source.loadVersion;
    const request = recognition.begin();
    setRecognizing(true);
    setError(null);
    try {
      const country = await recognizeProxyNodeCountry(selected, request.signal, version);
      if (!request.isCurrent() || !lifecycleHost.current()?.isOpenIdentity(key)) return;
      const label = formatProxyCountry(country);
      if (!country.previewId) throw new Error();
      setRegionEdits(current => {
        const next = { ...current };
        if (label === automatic) next[key] = { value: null, configName: addresses.source?.name, server };
        else delete next[key];
        return next;
      });
      setPreviews(current => {
        const next = { ...current };
        if (label === automatic) delete next[key];
        else next[key] = { id: country.previewId, label, version, server };
        return next;
      });
    } catch (reason) {
      if (request.isCurrent()) setError(reason instanceof ConfigError && reason.code === "proxy_address_source_unavailable"
        ? "来源已变化或没有可查询的公网地址" : "地区识别失败，请稍后重试");
    } finally {
      if (request.finish()) setRecognizing(false);
    }
  }

  async function save() {
    if (!canSave || !lifecycleHost.current()?.isOpenIdentity(key) || !saveGuard.acquire()) return;
    const request = savingRequest.begin();
    setSaving(true);
    setError(null);
    try {
      if (renaming && selected && source.target) {
        const target = { ...source.target, expectedVersion: settings.version };
        const region = Object.hasOwn(drafts, key) ? drafts[key]?.trim() || null : manualProxyRegion(settings, selected);
        const result = await saveProxyNodeInfo({ ...target,
          to: { provider: selected.provider, name: name.trim() }, region }, request.signal);
        if (!request.isCurrent()) return;
        setSettings(result.settings);
        refreshMerge();
        notify("节点名称已保存，请手动应用 " + result.config.name + " 使新名称生效");
        retained.delete(key);
        for (const [id, edit] of retained) {
          if (edit.draft) retained.set(id, { ...edit, draft: afterMemberRename(edit.draft, target, result) });
        }
        const remaining = changed.find(member => member.key !== key);
        if (remaining) {
          const rest = { ...names };
          const regions = { ...regionEdits };
          delete rest[key];
          delete regions[key];
          for (const id of Object.keys(rest)) rest[id] = retained.get(id)?.draft ?? rest[id]!;
          setNames(rest);
          setRegionEdits(regions);
          setSession(current => current && { ...current, members: current.members.filter(member => member.key !== key) });
          lifecycleHost.current()?.selectIdentity(remaining.key);
          setKey(remaining.key);
          void runtime.refreshAddresses();
          return;
        }
      } else {
        const changes = Object.fromEntries(regionChanges.map(member => [member.key, drafts[member.key] ?? null]));
        const next = commitProxyRegionDrafts(settings, regionChanges, changes);
        const saved = await saveProxyNodeSettings(next, Object.values(previews).map(item => item.id), request.signal);
        if (!request.isCurrent()) return;
        setSettings(saved);
        for (const member of members) retained.delete(member.key);
      }
      lifecycleHost.current()?.closeSession();
      setSession(null);
      setRegionEdits({});
      setNames({});
      setPreviews({});
      void runtime.refreshAddresses();
    } catch (reason) {
      if (!request.isCurrent()) return;
      if (reason instanceof ConfigError && reason.code === "proxy_node_name_conflict") {
        setError("已有同名节点或关联记录，请换一个名称");
      } else if (reason instanceof ConfigError && reason.code === "proxy_node_reference_uncertain") {
        setError("无法确认集合或监听器的代理引用，请核对配置后再改名。草稿已保留。");
      } else if (reason instanceof ConfigError && reason.code === "validation_failed") {
        setError("配置校验失败，请核对节点名称和引用。草稿已保留。");
      } else if (reason instanceof ConfigError && reason.code === "proxy_node_info_transaction_failed") {
        setError("保存未完成，请在配置中心核对源文件和节点设置");
      } else if (renaming && reason instanceof ConfigError && [403, 404, 409].includes(reason.status)) {
        setLoaded(false);
        setError("来源或设置已变化，请重新读取并核对草稿。");
      } else if (reason instanceof ConfigError && reason.code === "proxy_node_settings_conflict") {
        setLoaded(false);
        setError("地区已被其他设备修改。请重新读取并核对保留的草稿。");
      } else setError(reason instanceof ConfigError && reason.code === "proxy_address_source_unavailable"
        ? "识别预览已失效，请重新识别" : "保存失败，草稿已保留");
    } finally {
      saveGuard.release();
      if (request.finish()) setSaving(false);
    }
  }

  return {
    session, show, close, settings, selected, selectMember, server, region, editable, canSave, confirmVersion,
    canKeep: hasNames || regionChanges.some(member => !previews[member.key]),
    name, setName, nameEditable, renaming, invalidName, ip: source.ip,
    nameSource: nameBinding ? [nameBinding.configName, nameBinding.fileName].filter(Boolean).join(" · ") : source.reason,
    saveLabel: hasNames ? "保存当前成员" : "保存",
    setRegion: changeRegion, restoreAutomaticRegion: () => changeRegion(null),
    addressSource: addresses.source?.name, recognizing, recognizeIpApi, saving, save,
    error: error || (confirmVersion && selected
      ? issue?.message + "当前已保存的地区为“" + (manualProxyRegion(settings, selected) ?? "自动识别") + "”。"
      : issue?.message) || regionError || (stale ? "成员或地址已变化，请核对后再保存" : !valid ? "无法确认可编辑的节点身份，仅供查看" : null),
    retry: !loaded && error ? () => {
      reload();
      void runtime.refreshAddresses();
    } : null,
    preview: Boolean(previews[key]), changed,
    nameHint: hasNames && !renaming ? "请切回标有圆点的改名成员保存" : null,
  };
}
