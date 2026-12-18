import { useState } from "react"
import { RotateCw } from "lucide-react"

import type { CoreAction, CoreServiceStatus } from "@/api/systemClient"
import { Alert, AlertDescription } from "@/components/ui/alert"
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
import { SettingsGroup, SettingsToolRow } from "./ManagerSettingsFields"
import { coreFailureMessage, type ControllerConnection } from "./settingsActions"

export function CoreServiceRow({ service, connection, error, pending, disabled, onControl }: {
  service: CoreServiceStatus | null
  connection: ControllerConnection | null
  error: string | null
  pending: string | null
  disabled: boolean
  onControl: (action: CoreAction) => Promise<void>
}) {
  const [confirm, setConfirm] = useState<"restart" | "stop" | null>(null)
  const running = service?.running === true
  const canStart = service?.state === "inactive" || service?.state === "failed"
  const unknown = !service || service.state === "unknown"
  const canRestart = !disabled && connection !== "authentication-failed" && (running || (unknown && connection === "online"))
  const serviceLabel = !service ? (connection ? "状态未知" : "读取中") : running ? "运行中"
    : ({ active: "等待就绪", inactive: "已停止", activating: "启动中", deactivating: "停止中", failed: "启动失败", unknown: "状态未知" })[service.state]
  const controllerLabel = !connection ? "检测中" : connection === "online" ? "已连接"
    : connection === "authentication-failed" ? "认证失败" : "未连接"
  const issue = error || coreFailureMessage(service) || (connection === "authentication-failed" ? "请检查 Controller 连接凭据。"
    : running && connection === "unavailable" && !pending ? "Controller 无法连接，可尝试重启核心服务。" : null)
  const stopping = confirm === "stop"
  return <SettingsGroup title="核心服务">
    <SettingsToolRow label="Mihomo Core" description={serviceLabel + " · Controller " + controllerLabel}>
      <Button variant="outline" size="sm" disabled={!canRestart} onClick={() => setConfirm("restart")}>
        <RotateCw data-icon="inline-start" className={pending === "restart" ? "animate-spin" : undefined} />
        {pending === "restart" ? "重启中" : "重启"}
      </Button>
      <Switch aria-label="Mihomo Core" checked={running} disabled={disabled || (!running && !canStart)}
        onCheckedChange={checked => checked ? void onControl("start") : setConfirm("stop")} />
      <AlertDialog open={confirm !== null} onOpenChange={open => { if (!open) setConfirm(null) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{stopping ? "关闭" : "重启"} Mihomo Core？</AlertDialogTitle>
            <AlertDialogDescription>{stopping
              ? "代理、DNS 和 TUN 将中断，直到重新启动核心。本次关闭保留开机自启，网页和配置管理仍可使用。"
              : "重启会短暂中断代理、DNS 和 TUN，现有连接可能需要重新建立。"}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction variant="destructive" disabled={stopping ? disabled || !running : !canRestart}
              onClick={() => { if (confirm) void onControl(confirm); setConfirm(null) }}>
              {stopping ? "确认关闭" : "确认重启"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </SettingsToolRow>
    {issue && <Alert variant="destructive"><AlertDescription>{issue}</AlertDescription></Alert>}
  </SettingsGroup>
}
