import { useEffect, useState } from "react";
import {
  ConfigError, readProxyRenameTarget, resolveProxyNodeAddress,
  type ProxyAddresses, type ProxyNodeIdentity, type ProxyNodeSelection, type ProxyRenameTarget,
} from "@/api/configClient";

export type BoundRename = ProxyNodeSelection & ProxyRenameTarget;

export function useProxyNodeSource(member: ProxyNodeIdentity | undefined, server: string | null,
  addresses: ProxyAddresses, session: object | null) {
  const provider = member?.provider;
  const name = member?.name;
  const configName = addresses.source?.name;
  const version = addresses.source?.loadVersion;
  const sha256 = addresses.source?.sha256;
  const cached = server && addresses.countries[server]?.ip;
  const [resolution, setResolution] = useState<{ server: string; version: number; ip: string | null }>();
  const [lookup, setLookup] = useState<{ session: object; selection: ProxyNodeSelection; target?: BoundRename; reason?: string }>();

  useEffect(() => {
    if (!session || !name || provider === undefined || !server || version === undefined || cached) return;
    const controller = new AbortController();
    void resolveProxyNodeAddress({ provider, name }, version, controller.signal).then(result => {
      if (!controller.signal.aborted) setResolution({ server, version, ip: result.address === server ? result.ip : null });
    }).catch(() => {
      if (!controller.signal.aborted) setResolution({ server, version, ip: null });
    });
    return () => controller.abort();
  }, [session, server, cached, name, provider, version]);

  useEffect(() => {
    if (!session || !name || provider === undefined || !configName || !server || version === undefined) return;
    const controller = new AbortController();
    const selection = { configName, expectedLoadVersion: version, server, from: { provider, name } };
    void readProxyRenameTarget(selection, controller.signal).then(result => {
      if (controller.signal.aborted) return;
      setLookup(result.expectedSha256 === sha256 ? { session, selection, target: { ...selection, ...result } }
        : { session, selection, reason: "源配置版本已变化，请重新核对" });
    }).catch(reason => {
      if (!controller.signal.aborted) setLookup({ session, selection,
        reason: reason instanceof ConfigError && reason.code === "provider_file_read_only"
          ? "此来源由系统维护或只读" : "无法核对源文件或节点已变化" });
    });
    return () => controller.abort();
  }, [session, server, name, provider, configName, version, sha256]);

  const bound = lookup?.selection;
  const current = bound && lookup.session === session && bound.from.name === name && bound.from.provider === provider
    && bound.expectedLoadVersion === version && bound.configName === configName && bound.server === server
    && (!lookup.target || lookup.target.expectedSha256 === sha256) ? lookup : null;
  const resolved = resolution && resolution.server === server && resolution.version === version;
  return {
    ip: cached || (!server || version === undefined ? "未解析" : resolved ? resolution.ip || "未解析" : "解析中…"),
    target: current?.target,
    reason: current?.reason ?? (server && configName ? "正在核对来源…" : "节点来源无法确认"),
  };
}
