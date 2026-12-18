import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

import {
  ConfigConflictError, ConfigValidationError, ProxyNodeSettingsConflictError,
  ProxyNodeSettingsValidationError,
} from "../src/config/errors.ts";
import { ConfigStore } from "../src/config/store.ts";
import { parse } from "yaml";
import { ProviderFileService } from "../src/providerFiles/service.ts";
import { ProviderFileConflictError, ProviderFileReadOnlyError } from "../src/providerFiles/errors.ts";
import { ProxyMergeSettingsService } from "../src/proxyMergeSettings/service.ts";
import { nodeRenameTargetUnqueued, saveProxyNodeInfoUnqueued } from "../src/proxyNodeSettings/renameOperation.ts";
import { renameNodeInYaml, ProxyNodeNameConflictError, ProxyNodeReferenceError } from "../src/proxyNodeSettings/nodeRename.ts";
import { ProxyNodeSettingsService } from "../src/proxyNodeSettings/service.ts";

const fixtureDir = join(dirname(fileURLToPath(import.meta.url)), "fixtures");

test("proxy node regions persist across clients and enforce version conflicts", async () => {
  const root = await mkdtemp(join(tmpdir(), "mihomo-node-settings-"));
  const statePath = join(root, "proxy-node-settings.json");
  const first = new ProxyNodeSettingsService({ statePath });
  const second = new ProxyNodeSettingsService({ statePath });
  assert.deepEqual(await first.read(), { schemaVersion: 1, version: 0, regions: [] });
  const saved = await first.save({ expectedVersion: 0, regions: [{ provider: "source", name: "node", label: "Region" }] });
  assert.equal(saved.version, 1);
  assert.deepEqual((await second.read()).regions, saved.regions);
  await assert.rejects(
    second.save({ expectedVersion: 0, regions: [] }),
    ProxyNodeSettingsConflictError,
  );
});

test("proxy node regions reject invalid structures and retain the prior file on atomic failure", async () => {
  const root = await mkdtemp(join(tmpdir(), "mihomo-node-settings-"));
  const statePath = join(root, "proxy-node-settings.json");
  let fail = false;
  const service = new ProxyNodeSettingsService({
    statePath,
    beforeRename: async () => { if (fail) throw new Error("injected failure"); },
  });
  await service.save({ expectedVersion: 0, regions: [{ provider: "", name: "node", label: "Region" }] });
  const previous = await readFile(statePath, "utf8");
  fail = true;
  await assert.rejects(service.save({ expectedVersion: 1, regions: [] }));
  assert.equal(await readFile(statePath, "utf8"), previous);
  await assert.rejects(
    service.save({ expectedVersion: 1, regions: [{ provider: "", name: "", label: "Region" }] }),
    ProxyNodeSettingsValidationError,
  );
  await assert.rejects(
    service.save({ expectedVersion: 1, regions: [
      { provider: "", name: "node", label: "A" },
      { provider: "", name: "node", label: "B" },
    ] }),
    ProxyNodeSettingsValidationError,
  );
});

test("proxy node region migration preserves the label and publishes one new version", async () => {
  const root = await mkdtemp(join(tmpdir(), "mihomo-node-settings-"));
  const service = new ProxyNodeSettingsService({ statePath: join(root, "proxy-node-settings.json") });
  await service.save({ expectedVersion: 0, regions: [{ provider: "", name: "old", label: "Region" }] });
  const migrated = await service.migrateRegionUnqueued({
    expectedVersion: 1,
    from: { provider: "", name: "old" },
    to: { provider: "", name: "new" },
    region: "Region",
  });
  assert.equal(migrated.version, 2);
  assert.deepEqual(migrated.regions, [{ provider: "", name: "new", label: "Region" }]);
});

test("node rename safely updates exact simple and logical Mihomo policy references", () => {
  const yaml = "proxies:\n  - name: old\n    type: ss\n  - name: other\n    type: ss\nproxy-groups:\n  - name: group\n    type: select\n    proxies: [old, other]\nrules:\n  - DOMAIN,example.test,old,no-resolve\n  - MATCH,old\n  - AND,((DOMAIN,a.example),(NETWORK,TCP)), old , no-resolve\n  - OR,((DOMAIN,b.example),(NETWORK,UDP)),old\n  - NOT,(DOMAIN,c.example),old\n  - SUB-RULE,child,old\nsub-rules:\n  child:\n    - MATCH,old\ndialer-proxy: old\n";
  const renamed = renameNodeInYaml(yaml, "old", "new");
  const result = parse(renamed) as { rules: string[]; "sub-rules": Record<string, string[]> };
  assert.deepEqual(result.rules, [
    "DOMAIN,example.test,new,no-resolve",
    "MATCH,new",
    "AND,((DOMAIN,a.example),(NETWORK,TCP)), new , no-resolve",
    "OR,((DOMAIN,b.example),(NETWORK,UDP)),new",
    "NOT,(DOMAIN,c.example),new",
    "SUB-RULE,child,old",
  ]);
  assert.deepEqual(result["sub-rules"].child, ["MATCH,new"]);
  assert.throws(() => renameNodeInYaml(yaml, "old", "other"), ProxyNodeNameConflictError);
  assert.throws(() => renameNodeInYaml(yaml, "missing", "next"), ConfigConflictError);
  assert.throws(() => renameNodeInYaml("proxies: [{name: old}, {name: old}]", "old", "next"), ConfigConflictError);
  assert.throws(
    () => renameNodeInYaml("proxies:\n - {name: old}\nrules:\n - AND,((DOMAIN,a.example),old\n", "old", "new"),
    /括号不平衡/,
  );
});

test("rename updates direct provider and listener policies and rejects ambiguous YAML", () => {
  const refs = [
    "proxy-providers: {one: {proxy: old, path: old}, two: {proxy: old-extra}}",
    "rule-providers: {item: {proxy: old}}",
    "listeners: [{proxy: old, name: old}, {proxy: other}]",
    "metadata: {proxy: old}",
  ].join("\n");
  for (const file of [true, false]) {
    const result = parse(renameNodeInYaml((file ? "" : "proxies: [{name: old}]\n") + refs, "old", "next", file));
    assert.deepEqual(result["proxy-providers"], { one: { proxy: "next", path: "old" }, two: { proxy: "old-extra" } });
    assert.equal(result["rule-providers"].item.proxy, "next");
    assert.deepEqual(result.listeners, [{ proxy: "next", name: "old" }, { proxy: "other" }]);
    assert.equal(result.metadata.proxy, "old");
  }
  for (const yaml of ["policy: &p old\nlisteners: [{proxy: *p}]", "listeners: [{proxy: &p old}]\nmetadata: *p",
    "proxy-groups: [{name: old}]\nrule-providers: {one: {proxy: old}}"]) {
    assert.throws(() => renameNodeInYaml(yaml, "old", "next", true), ProxyNodeReferenceError);
  }
});

for (const provider of ["default", "fixture"]) {
  test("rename validates the selected source and migrates exact settings with rollback: " + provider, async t => {
    const root = await mkdtemp(join(tmpdir(), "mihomo-rename-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const configName = "sample.yaml";
    const configPath = join(root, configName);
    const providerDir = join(root, "providers");
    await mkdir(providerDir);
    const inline = provider === "default";
    const nodePath = inline ? configPath : join(providerDir, "nodes.yaml");
    const nodes = "proxies:\n  - { name: old, type: socks5, server: edge.example.test, port: 1080 }\n  - { name: other, type: socks5, server: second.example.test, port: 1080, dialer-proxy: old }\n";
    const content = (inline ? nodes : "proxy-providers:\n  fixture: { type: file, path: ./providers/nodes.yaml }\n") +
      "proxy-groups:\n  - { name: group, type: select, proxies: [old, DIRECT] }\nrules: [\"MATCH,old\"]\n";
    await writeFile(configPath, content);
    if (!inline) await writeFile(nodePath, nodes, { mode: 0o640 });
    const before = await stat(nodePath);
    const store = new ConfigStore({ configPath, dataDir: root, mihomoBinary: process.execPath, validationTimeoutMs: 3000,
      maxContentBytes: 8192, validatorArgsPrefix: [join(fixtureDir, "validator.mjs"), "-"] });
    const files = new ProviderFileService({ providerDir, dataDir: root, store, maxContentBytes: 8192, statePath: join(root, "files.json") });
    await files.init();
    let fail = false;
    const settings = new ProxyNodeSettingsService({ statePath: join(root, "regions.json"),
      beforeRename: async () => { if (fail) throw new Error("injected"); } });
    const merge = new ProxyMergeSettingsService({ statePath: join(root, "merge.json") });
    const from = { provider, name: "old" }, to = { provider, name: "new" };
    const peer = { provider: "peer", name: "old" };
    await settings.save({ expectedVersion: 0, regions: [{ ...from, label: "A" }, { ...peer, label: "B" }] });
    await merge.save({ expectedVersion: 0, groups: [{ id: "pair", source: "manual", displayName: "Pair", members: [from, peer] }], exclusions: [] });
    const source = { name: configName, sha256: (await store.read()).sha256, loadVersion: 5, generatedVersion: "fixture" };
    const context = { store, files, settings, merge, subscriptionManaged: false, applied: { source, content } };
    const selected = { expectedLoadVersion: 5, server: "edge.example.test", from, configName };
    const input = { ...selected, ...await nodeRenameTargetUnqueued(selected, context), to, expectedVersion: 1, region: "A" };
    await assert.rejects(saveProxyNodeInfoUnqueued({ ...input, to: { provider, name: "other" } }, context), ProxyNodeNameConflictError);
    await assert.rejects(saveProxyNodeInfoUnqueued({ ...input, expectedSha256: "0".repeat(64) }, context), ConfigConflictError);
    await assert.rejects(saveProxyNodeInfoUnqueued(input, { ...context, subscriptionManaged: true }), ProviderFileReadOnlyError);
    if (!inline) {
      await assert.rejects(saveProxyNodeInfoUnqueued({ ...input, expectedFileSha256: "0".repeat(64) }, context), ProviderFileConflictError);
      await assert.rejects(saveProxyNodeInfoUnqueued(input, { ...context, applied: { source, content: content.replace("type: file", "type: http") } }), ProviderFileReadOnlyError);
    }
    await assert.rejects(saveProxyNodeInfoUnqueued({ ...input, to: { provider, name: "INVALID" } }, context), ConfigValidationError);
    fail = true;
    await assert.rejects(saveProxyNodeInfoUnqueued(input, context), /injected/);
    assert.equal(await readFile(configPath, "utf8"), content);
    assert.equal(await readFile(nodePath, "utf8"), inline ? content : nodes);
    assert.deepEqual((await merge.read()).groups[0]?.members, [from, peer]);
    fail = false;
    const saved = await saveProxyNodeInfoUnqueued({ ...input, ...await nodeRenameTargetUnqueued(selected, context) }, context);
    const body = parse(await readFile(nodePath, "utf8"));
    assert.equal(body.proxies[0].name, "new");
    assert.equal(saved.config.sha256, (await store.read()).sha256);
    if (inline) assert.equal(saved.file, undefined);
    else {
      const snapshot = await files.nodeFileUnqueued(await store.read(), provider);
      assert.deepEqual(saved.file, { name: snapshot.fileName, sha256: snapshot.sha256 });
    }
    assert.equal(body.proxies[1]["dialer-proxy"], "new");
    const config = parse(await readFile(configPath, "utf8"));
    assert.deepEqual(config["proxy-groups"][0].proxies, ["new", "DIRECT"]);
    assert.deepEqual(config.rules, ["MATCH,new"]);
    assert.deepEqual(saved.merge.groups[0]?.members, [to, peer]);
    assert.deepEqual(saved.settings.regions, [{ ...peer, label: "B" }, { ...to, label: "A" }]);
    const after = await stat(nodePath);
    assert.deepEqual([after.mode, after.uid, after.gid], [before.mode, before.uid, before.gid]);
  });
}
