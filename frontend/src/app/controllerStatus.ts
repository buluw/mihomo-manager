import { useCallback, useEffect, useRef, useState } from "react";

import { readCoreServiceStatus } from "@/api/systemClient";
import { ControllerError, controllerApi, subscribeController } from "@/api/controllerClient";
import type { Json, Notify } from "@/shared/types";
import {
  StatusRequestController,
  startControllerStatusLifecycle,
  statusAfterFailure,
} from "./statusRequest";

const STATUS_POLL_INTERVAL = 10_000;

export function useControllerStatus(notify: Notify) {
  const [status, setStatus] = useState<Json | null>(null);
  const [statusError, setStatusError] = useState(false);
  const stopped = status?.coreStopped === true;
  const statusRequest = useRef<StatusRequestController<Json> | null>(null);

  const runStatusRequest = useCallback(
    (report = false) => statusRequest.current?.run(report) ?? Promise.resolve(),
    [],
  );
  const refreshStatus = useCallback(() => runStatusRequest(false), [runStatusRequest]);
  const refreshStatusWithReport = useCallback(() => runStatusRequest(true), [runStatusRequest]);

  useEffect(() => {
    const controller = new StatusRequestController<Json>(
      async (signal) => {
        const isStopped = async () => {
          const service = await readCoreServiceStatus(signal).catch(() => null);
          return service?.state === "inactive" && !service.running && !service.failure;
        };
        const offline = { controller: false, coreStopped: true };
        if (stopped && await isStopped()) return offline;
        const snapshot = await Promise.all([
          controllerApi<Json>("/version", { signal }),
          controllerApi<Json>("/configs", { signal }),
          controllerApi<Json>("/connections", { signal }),
        ]).catch(async error => {
          if (!stopped && !signal.aborted && !(error instanceof ControllerError && [401, 403].includes(error.status))
            && await isStopped()) return null;
          throw error;
        });
        if (!snapshot) return offline;
        const [version, configs, connections] = snapshot;
        return {
          controller: true, coreStopped: false,
          version: version.version || version.meta,
          mode: configs.mode,
          configs,
          connections: connections.connections?.length || 0,
        };
      },
      {
        success: (next) => {
          setStatus((current) => next.coreStopped ? next : { ...current, ...next });
          setStatusError(false);
        },
        failure: (error, report) => {
          setStatus(statusAfterFailure());
          setStatusError(true);
          if (report) notify((error as Error).message, "error");
        },
      },
    );
    statusRequest.current = controller;

    const stopLifecycle = startControllerStatusLifecycle({
      request: () => controller.run(),
      connectStreams: () => {
        if (stopped) return () => {};
        const stopTraffic = subscribeController<Json>(
          "/traffic",
          (traffic) => {
            const trafficAt = Date.now();
            setStatus((current) => ({ ...current, traffic, trafficAt }));
          },
          (trafficConnected) => setStatus((current) => ({
            ...current, trafficConnected, ...(!trafficConnected && { traffic: null }),
          })),
        );
        const stopMemory = subscribeController<Json>(
          "/memory",
          (memory) => setStatus((current) => ({ ...current, memory: memory.inuse || 0 })),
          (memoryConnected) => setStatus((current) => ({ ...current, memoryConnected })),
        );
        return () => {
          stopTraffic();
          stopMemory();
        };
      },
      eventTarget: window,
      schedule: (callback) => window.setInterval(callback, STATUS_POLL_INTERVAL),
      cancelSchedule: (timer) => window.clearInterval(timer),
    });

    return () => {
      stopLifecycle();
      controller.dispose();
      if (statusRequest.current === controller) statusRequest.current = null;
    };
  }, [notify, stopped]);

  return { status, statusError, refreshStatus, refreshStatusWithReport };
}
