import { isMap, isScalar, isSeq, parseDocument, visit } from "yaml";
import { ConfigConflictError, ProxyNodeSettingsValidationError } from "../config/errors.js";

export class ProxyNodeNameConflictError extends Error {}
export class ProxyNodeReferenceError extends Error {}

// Only these direct proxy fields select a policy. Other mappings can use the same key as data.
function renameProxyReferences(document: ReturnType<typeof parseDocument>, oldName: string, newName: string) {
  let changed = false;
  for (const section of ["proxy-providers", "rule-providers", "listeners"]) {
    const container = document.get(section, true);
    if (container == null || (isScalar(container) && container.value == null)) continue;
    const entries = section === "listeners" && isSeq(container) ? container.items
      : section !== "listeners" && isMap(container) ? container.items.map(pair => pair.value) : null;
    if (!entries) throw new ProxyNodeReferenceError();
    for (const entry of entries) {
      if (!isMap(entry) || entry.has("<<")) throw new ProxyNodeReferenceError();
      const policy = entry.get("proxy", true);
      if (policy == null) continue;
      if (!isScalar(policy)) throw new ProxyNodeReferenceError();
      if (policy.value !== oldName) continue;
      if (policy.anchor || entry.anchor || (isMap(container) || isSeq(container)) && container.anchor) {
        throw new ProxyNodeReferenceError();
      }
      policy.value = newName;
      changed = true;
    }
  }
  return changed;
}

function topLevelRuleFields(rule: string) {
  const fields: Array<{ start: number; end: number }> = [];
  let start = 0;
  let depth = 0;
  for (let index = 0; index < rule.length; index += 1) {
    const character = rule[index];
    if (character === "(") depth += 1;
    else if (character === ")") {
      depth -= 1;
      if (depth < 0) throw new ProxyNodeSettingsValidationError("规则括号不平衡，无法安全修改节点引用");
    } else if (character === "," && depth === 0) {
      fields.push({ start, end: index });
      start = index + 1;
    }
  }
  if (depth !== 0) throw new ProxyNodeSettingsValidationError("规则括号不平衡，无法安全修改节点引用");
  fields.push({ start, end: rule.length });
  return fields;
}

function renamedRule(rule: string, oldName: string, newName: string) {
  const fields = topLevelRuleFields(rule);
  const type = rule.slice(fields[0]!.start, fields[0]!.end).trim().toUpperCase();
  if (type === "SUB-RULE") return rule;
  const policyIndex = (type === "MATCH" || type === "FINAL") ? 1 : 2;
  const policy = fields[policyIndex];
  if (!policy) throw new ProxyNodeSettingsValidationError("规则字段不完整，无法安全修改节点引用");
  const original = rule.slice(policy.start, policy.end);
  if (original.trim() !== oldName) return rule;
  const leading = original.match(/^\s*/)?.[0] ?? "";
  const trailing = original.match(/\s*$/)?.[0] ?? "";
  return `${rule.slice(0, policy.start)}${leading}${newName}${trailing}${rule.slice(policy.end)}`;
}

function parseNodes(content: string) {
  const document = parseDocument(content);
  if (document.errors.length) throw new ProxyNodeSettingsValidationError("invalid node source");
  const proxies = document.get("proxies", true);
  const nodes = isSeq(proxies) ? proxies.items.filter(isMap) : [];
  return { document, nodes };
}

export function assertNodeSource(content: string, oldName: string, server: string) {
  const { nodes } = parseNodes(content);
  const matches = nodes.filter(node => node.get("name") === oldName);
  if (matches.length !== 1 || matches[0]?.get("server") !== server) {
    throw new ConfigConflictError("proxy node source changed");
  }
}

// A file provider owns the declaration. The selected config may also refer to it by name.
export function renameNodeInYaml(content: string, oldName: string, newName: string, referencesOnly = false) {
  const normalized = newName.trim();
  if (!normalized || normalized === oldName || normalized.length > 256 || /[,\r\n\0]/.test(normalized)) {
    throw new ProxyNodeSettingsValidationError("invalid proxy node name");
  }
  const { document, nodes } = parseNodes(content);
  const groups = document.get("proxy-groups", true);
  if (nodes.some(node => node.get("name") === normalized) ||
      (isSeq(groups) && groups.items.some(group => isMap(group) && group.get("name") === normalized))) {
    throw new ProxyNodeNameConflictError();
  }
  const matches = nodes.filter(node => node.get("name") === oldName);
  if (matches.length !== (referencesOnly ? 0 : 1)) throw new ConfigConflictError("proxy node identity changed");
  if (isSeq(groups) && groups.items.some(group => isMap(group) && group.get("name") === oldName)) {
    throw new ProxyNodeReferenceError();
  }
  let changed = renameProxyReferences(document, oldName, normalized) || !referencesOnly;
  if (!referencesOnly) matches[0]!.set("name", normalized);
  function updateRule(item: { value: unknown }) {
    const next = renamedRule(item.value as string, oldName, normalized);
    if (next !== item.value) { item.value = next; changed = true; }
  }
  visit(document, {
    Pair(_key, pair) {
      if (!isScalar(pair.key) || typeof pair.key.value !== "string") return;
      const field = pair.key.value;
      if (field === "dialer-proxy" && isScalar(pair.value) && pair.value.value === oldName) {
        pair.value.value = normalized; changed = true;
      }
      if (field === "proxies" && isSeq(pair.value)) {
        pair.value.items.forEach((item) => {
          if (isScalar(item) && item.value === oldName) { item.value = normalized; changed = true; }
        });
      }
      if (field === "rules" && isSeq(pair.value)) {
        pair.value.items.forEach((item) => {
          if (isScalar(item) && typeof item.value === "string") {
            updateRule(item);
          }
        });
      }
      if (field === "sub-rules" && isMap(pair.value)) {
        pair.value.items.forEach((subRule) => {
          if (!isSeq(subRule.value)) return;
          subRule.value.items.forEach((item) => {
            if (isScalar(item) && typeof item.value === "string") {
              updateRule(item);
            }
          });
        });
      }
    },
  });
  return changed ? document.toString({ lineWidth: 0 }) : content;
}
