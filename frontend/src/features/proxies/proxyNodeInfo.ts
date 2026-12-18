import type {
  ProxyNodeIdentity,
  ProxyNodeSettings,
  ProxyNodeSelection, ProxyRenameTarget, saveProxyNodeInfo,
} from "../../api/configClient.ts";

import { proxyIdentityKey } from "./proxyMergeSettings.ts";

export const EMPTY_PROXY_NODE_SETTINGS: ProxyNodeSettings = {
  schemaVersion: 1,
  version: 0,
  regions: [],
};

export function manualProxyRegion(
  settings: ProxyNodeSettings,
  identity: ProxyNodeIdentity,
) {
  return settings.regions.find((entry) => proxyIdentityKey(entry) === proxyIdentityKey(identity))?.label ?? null;
}

export function setManualProxyRegion(
  settings: ProxyNodeSettings,
  identity: ProxyNodeIdentity,
  label: string,
) {
  const key = proxyIdentityKey(identity);
  const regions = settings.regions.filter((entry) => proxyIdentityKey(entry) !== key);
  if (label.trim()) regions.push({ ...identity, label: label.trim() });
  return { ...settings, regions };
}

export function migrateManualProxyRegion(
  settings: ProxyNodeSettings,
  from: ProxyNodeIdentity,
  to: ProxyNodeIdentity,
  label = manualProxyRegion(settings, from) ?? "",
) {
  return setManualProxyRegion(setManualProxyRegion(settings, from, ""), to, label);
}

export function displayedProxyRegion(
  automatic: string | null,
  settings: ProxyNodeSettings,
  identity: ProxyNodeIdentity,
) {
  return manualProxyRegion(settings, identity) ?? automatic;
}

export type ProxyRegionDrafts = Record<string, string | null>;

type RenameBinding = ProxyNodeSelection & ProxyRenameTarget & { expectedVersion: number };
export type RenameDraft = { value: string; origin: RenameBinding; expected: RenameBinding; afterLoad?: number };

// Only advance versions proven by our own successful save. Re-read the member before using them.
export function afterMemberRename(draft: RenameDraft, saved: RenameBinding, result: Awaited<ReturnType<typeof saveProxyNodeInfo>>): RenameDraft {
  const target = draft.expected;
  if (target.configName !== saved.configName || result.config.name !== saved.configName ||
      target.expectedSha256 !== saved.expectedSha256 || target.expectedMergeVersion !== saved.expectedMergeVersion) return draft;
  const sameFile = target.fileName && target.fileName === saved.fileName;
  if (sameFile && (target.expectedFileSha256 !== saved.expectedFileSha256 || result.file?.name !== target.fileName)) return draft;
  // A region conflict acknowledged for one member still needs review on the others.
  const expectedVersion = target.expectedVersion === saved.expectedVersion ? result.settings.version : target.expectedVersion;
  return { ...draft, afterLoad: saved.expectedLoadVersion, expected: { ...target, expectedVersion,
    expectedSha256: result.config.sha256, expectedMergeVersion: result.merge.version,
    ...(sameFile && { expectedFileSha256: result.file!.sha256 }) } };
}

export function renameDraftIssue(draft: RenameDraft, source: ProxyNodeSelection & ProxyRenameTarget | undefined,
  configName: string | undefined, loadVersion: number | undefined, settingsVersion: number) {
  const { origin, expected, afterLoad } = draft;
  if (configName !== origin.configName) return { message: "草稿属于 " + origin.configName + "，请切回原配置核对" };
  if (afterLoad !== undefined && (loadVersion === undefined || loadVersion <= afterLoad)) {
    return { message: "草稿已保留，请关闭后手动应用 " + origin.configName + "，再打开此成员继续编辑" };
  }
  if (!source) return { message: "正在核对草稿来源，核对通过后可继续编辑" };
  if (source.configName !== origin.configName || source.fileName !== origin.fileName ||
      source.server !== origin.server || proxyIdentityKey(source.from) !== proxyIdentityKey(origin.from) ||
      source.expectedLoadVersion !== loadVersion || source.expectedLoadVersion < origin.expectedLoadVersion ||
      source.expectedSha256 !== expected.expectedSha256 || source.expectedFileSha256 !== expected.expectedFileSha256 ||
      source.expectedMergeVersion !== expected.expectedMergeVersion || settingsVersion < expected.expectedVersion) {
    return { message: "草稿对应的文件、成员或设置版本已变化，请核对原来源" };
  }
  if (settingsVersion > expected.expectedVersion) {
    return { message: "地区设置已更新，请核对当前成员的地区草稿。", canConfirm: true };
  }
  return null;
}


export function previewAutomaticProxyRegion(drafts: ProxyRegionDrafts, identityKey: string): ProxyRegionDrafts {
  return { ...drafts, [identityKey]: null };
}

export class ProxyNodeInfoSaveGuard {
  private locked = false;

  acquire() {
    if (this.locked) return false;
    this.locked = true;
    return true;
  }

  release() {
    this.locked = false;
  }

  edit(action: () => void) {
    if (this.locked) return false;
    action();
    return true;
  }
}

export function proxyRegionDraftValue(
  drafts: ProxyRegionDrafts,
  settings: ProxyNodeSettings,
  identity: ProxyNodeIdentity,
  automatic: string | null,
) {
  const key = proxyIdentityKey(identity);
  return Object.hasOwn(drafts, key)
    ? drafts[key] ?? automatic ?? ""
    : displayedProxyRegion(automatic, settings, identity) ?? "";
}

export function commitProxyRegionDrafts(
  settings: ProxyNodeSettings,
  identities: ProxyNodeIdentity[],
  drafts: ProxyRegionDrafts,
) {
  const byKey = new Map(identities.map((identity) => [proxyIdentityKey(identity), identity]));
  return Object.entries(drafts).reduce((current, [key, label]) => {
    const identity = byKey.get(key);
    if (!identity) throw new Error("成员身份已变化，请重新打开节点信息");
    return setManualProxyRegion(current, { provider: identity.provider, name: identity.name }, label ?? "");
  }, settings);
}
