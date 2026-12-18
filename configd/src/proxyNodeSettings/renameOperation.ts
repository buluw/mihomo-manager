import { parseDocument } from "yaml";
import { ConfigConflictError, ProxyMergeSettingsConflictError, ProxyNodeInfoTransactionError,
  ProxyNodeSettingsConflictError } from "../config/errors.js";
import type { ConfigStore } from "../config/store.js";
import type { ProxyAddressSource } from "../config/proxyAddresses.js";
import { hash } from "../providerFiles/controlledFiles.js";
import { ProviderFileConflictError, ProviderFileReadOnlyError } from "../providerFiles/errors.js";
import type { ProviderFileService } from "../providerFiles/service.js";
import type { ProxyMergeSettingsService } from "../proxyMergeSettings/service.js";
import type { ProxyNodeIdentity, ProxyNodeRegionMigration, ProxyNodeSettingsService } from "./service.js";
import { assertNodeSource, ProxyNodeNameConflictError, renameNodeInYaml } from "./nodeRename.js";

export type NodeSelection = {
  configName: string; expectedLoadVersion: number; from: ProxyNodeIdentity; server: string;
};
export type NodeRename = NodeSelection & ProxyNodeRegionMigration & {
  expectedSha256: string; fileName?: string; expectedFileSha256?: string; expectedMergeVersion: number;
};
type Sources = {
  store: Pick<ConfigStore, "read" | "validateUnqueued" | "saveFileUnqueued" | "restoreFileUnqueued">;
  files: Pick<ProviderFileService, "ensureProviderOperationRecovered" | "nodeFileUnqueued" | "saveNodeWorkspaceUnqueued">;
  applied: { source: ProxyAddressSource; content: string };
  subscriptionManaged: boolean;
  merge: Pick<ProxyMergeSettingsService, "read" | "saveUnqueued">;
};

async function readTarget(input: NodeSelection, context: Sources) {
  const { applied, files, store } = context;
  if (context.subscriptionManaged) throw new ProviderFileReadOnlyError();
  if (input.configName !== applied.source.name || input.expectedLoadVersion !== applied.source.loadVersion) {
    throw new ConfigConflictError();
  }
  await files.ensureProviderOperationRecovered();
  const source = await store.read(input.configName);
  if (source.sha256 !== applied.source.sha256) throw new ConfigConflictError();
  const { provider, name } = input.from;
  const inline = !provider || provider === "default";
  const declaration = ["proxy-providers", provider];
  const runtime = parseDocument(applied.content);
  if (inline && runtime.hasIn(declaration)) throw new ProviderFileReadOnlyError();
  const file = inline ? null : await files.nodeFileUnqueued(source, provider);
  if (file && (runtime.getIn([...declaration, "type"]) !== "file" ||
    runtime.getIn([...declaration, "path"]) !== file.referencePath || runtime.hasIn([...declaration, "payload"]))) {
    throw new ProviderFileReadOnlyError();
  }
  assertNodeSource(file?.content ?? source.content, name, input.server);
  return { source, file, merge: await context.merge.read() };
}

export async function nodeRenameTargetUnqueued(input: NodeSelection, context: Sources) {
  const { source, file, merge } = await readTarget(input, context);
  return { expectedSha256: source.sha256, expectedMergeVersion: merge.version,
    ...(file && { fileName: file.fileName, expectedFileSha256: file.sha256 }) };
}

export async function saveProxyNodeInfoUnqueued(input: NodeRename, context: Sources & {
  settings: Pick<ProxyNodeSettingsService, "read" | "migrateRegionUnqueued">;
}) {
  const { store, files, settings, merge } = context;
  const { source, file, merge: previous } = await readTarget(input, context);
  if (source.sha256 !== input.expectedSha256) throw new ConfigConflictError();
  if (file?.fileName !== input.fileName || file?.sha256 !== input.expectedFileSha256) throw new ProviderFileConflictError();
  if (previous.version !== input.expectedMergeVersion) throw new ProxyMergeSettingsConflictError();
  const current = await settings.read();
  if (current.version !== input.expectedVersion) throw new ProxyNodeSettingsConflictError();
  const { from, to } = input;
  const matches = (entry: ProxyNodeIdentity, target: ProxyNodeIdentity) =>
    entry.name === target.name && entry.provider === target.provider;
  const members = [...previous.groups.flatMap(group => group.members), ...previous.exclusions];
  if ([...members, ...current.regions].some(entry => matches(entry, to))) throw new ProxyNodeNameConflictError();
  const migrate = (entry: ProxyNodeIdentity) => matches(entry, from) ? to : entry;
  const content = renameNodeInYaml(source.content, from.name, to.name, Boolean(file));
  const body = file && { category: "proxy" as const, name: from.provider, fileName: file.fileName,
    content: renameNodeInYaml(file.content, from.name, to.name), expectedSha256: file.sha256 };
  if (!body) await store.validateUnqueued(content, source.name);
  const saved = body
    ? await files.saveNodeWorkspaceUnqueued(source, content, body, mapped => store.validateUnqueued(mapped))
    : await store.saveFileUnqueued(source.name, content, source.sha256, true);
  let merged = previous;
  try {
    if (members.some(member => matches(member, from))) {
      merged = await merge.saveUnqueued({ expectedVersion: previous.version,
        groups: previous.groups.map(group => ({ ...group, members: group.members.map(migrate) })),
        exclusions: previous.exclusions.map(migrate) });
    }
    return { config: { name: saved.name, sha256: saved.sha256 },
      ...(body && { file: { name: body.fileName, sha256: hash(body.content) } }),
      settings: await settings.migrateRegionUnqueued(input), merge: merged };
  } catch (error) {
    const rollback: Promise<unknown>[] = [file && body
      ? files.saveNodeWorkspaceUnqueued(saved, source.content, { ...body, content: file.content, expectedSha256: hash(body.content) })
      : store.restoreFileUnqueued(source.name, source.content, saved.sha256)];
    if (merged !== previous) rollback.push(merge.saveUnqueued({ ...previous, expectedVersion: merged.version }));
    const restored = await Promise.allSettled(rollback);
    if (restored.some(item => item.status === "rejected")) throw new ProxyNodeInfoTransactionError();
    throw error;
  }
}
