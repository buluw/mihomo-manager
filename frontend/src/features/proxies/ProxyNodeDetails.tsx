import { Eye, Pencil, Info, MapPinned, RotateCcw } from "lucide-react"
import { StatusDot } from "@/components/patterns/page-kit"
import { Button } from "@/components/ui/button"
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Separator } from "@/components/ui/separator"
import { Spinner } from "@/components/ui/spinner"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { cn } from "@/lib/utils"
import { proxyDelayFailureLabel, proxyProtocolOptionColumns, type ProxyDelaySample } from "./proxyLogic"
import type { useProxyNodeInfo } from "./useProxyNodeInfo"

export function ProxyDetailsButton({ label, onOpen, cardStyle, className }: {
  label: string; onOpen: () => void; cardStyle?: boolean; className?: string
}) {
  return <Button variant="ghost" size="icon" aria-label={(cardStyle ? "查看 " : "编辑 ") + label + " 节点信息"} title={cardStyle ? "查看节点信息" : "编辑节点信息"} aria-haspopup="dialog"
    onClick={event => { event.stopPropagation(); onOpen() }} onKeyDown={event => event.stopPropagation()}
    className={cn(className, cardStyle && "pointer-events-auto -mr-1.5 size-8 rounded-full bg-transparent text-muted-foreground hover:bg-foreground/8 hover:text-foreground dark:hover:bg-foreground/8 active:translate-y-0 max-md:min-h-8 max-md:min-w-8 max-md:[&_svg:not([class*=size-])]:size-3.5")}>
    {cardStyle ? <Eye /> : <Pencil />}
  </Button>
}

export type ProxyNodeDetailsProps = {
  workspace: ReturnType<typeof useProxyNodeInfo>
  delaySampleFor: (name: string) => ProxyDelaySample
}

export function ProxyNodeDetails({ workspace, delaySampleFor }: ProxyNodeDetailsProps) {
  const { session, selected, addressSource } = workspace
  if (!session || !selected) return null
  function details(member: { name: string; protocol: string }) {
    const sample = delaySampleFor(member.name)
    const failed = proxyDelayFailureLabel(sample)
    const tone = failed || (sample.delay ?? 0) > 800 ? "error" : !sample.delay ? "muted" : sample.delay >= 300 ? "warn" : "ok"
    const columns = proxyProtocolOptionColumns(member.name, member.protocol, sample)
    return { ...columns,
      latency: <span className={cn("flex shrink-0 items-center gap-2 font-mono text-xs", failed && "text-destructive")}>
        <StatusDot tone={tone} />{columns.delayLabel}
      </span> }
  }
  const current = details(selected)
  return <div className="flex min-h-0 flex-col gap-3 overflow-y-auto px-1 py-1">
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 gap-y-3 text-[13px] [&>dt]:text-muted-foreground [&>dd]:text-right [&>dd]:[overflow-wrap:anywhere]">
      <dt className="flex items-center gap-1">Server
        <Tooltip><TooltipTrigger render={<Button variant="ghost" size="icon-xs" aria-label="地址来源" />}><Info /></TooltipTrigger>
          <TooltipContent>{addressSource ? "来自最近成功加载的生成文件（" + addressSource + "）" : "地址来源未知"}</TooltipContent>
        </Tooltip>
      </dt><dd>{workspace.server || "暂不可用"}</dd>
      <dt>IP 地址</dt><dd className="font-mono">{workspace.ip}</dd>
      <dt>当前协议</dt><dd>{current.protocol}</dd>
      <dt>延迟</dt><dd className="justify-self-end">{current.latency}</dd>
    </dl>
    <FieldGroup className="gap-3">
      <Field data-invalid={Boolean(workspace.invalidName)}>
        <FieldLabel htmlFor="proxy-node-name">节点名称</FieldLabel>
        <Input id="proxy-node-name" value={workspace.name} maxLength={256} readOnly={!workspace.nameEditable}
          aria-invalid={Boolean(workspace.invalidName)} onChange={event => workspace.setName(event.target.value)} />
        <FieldDescription className="[overflow-wrap:anywhere]">
          {workspace.nameSource}{workspace.renaming && " · 改名后请手动应用配置"}
        </FieldDescription>
        {workspace.invalidName && <FieldError>{workspace.invalidName}</FieldError>}
      </Field>
      <Field orientation="horizontal" className="grid grid-cols-[auto_minmax(0,1fr)_auto_auto] gap-2">
        <FieldLabel htmlFor="proxy-node-region">地区</FieldLabel>
        <Input id="proxy-node-region" className="min-w-0" value={workspace.region} maxLength={160}
          onChange={event => workspace.setRegion(event.target.value)} placeholder="自动识别" disabled={!workspace.editable} />
        <Tooltip><TooltipTrigger render={<Button size="icon-sm" variant="outline" aria-label="识别此节点地区"
          disabled={!workspace.editable || workspace.renaming || workspace.recognizing || !workspace.server || !addressSource}
          onClick={() => void workspace.recognizeIpApi()} />}>{workspace.recognizing ? <Spinner /> : <MapPinned />}</TooltipTrigger>
          <TooltipContent>用 ip-api.com 识别此节点，保存后生效</TooltipContent></Tooltip>
        <Tooltip><TooltipTrigger render={<Button size="icon-sm" variant="ghost" aria-label="恢复自动识别"
          disabled={!workspace.editable} onClick={workspace.restoreAutomaticRegion} />}><RotateCcw /></TooltipTrigger>
          <TooltipContent>恢复自动识别</TooltipContent></Tooltip>
      </Field>
    </FieldGroup>
    {workspace.preview && <p role="status" className="text-xs text-muted-foreground">保存或取消识别预览后可改名</p>}
    {workspace.nameHint && <p role="status" className="text-xs text-muted-foreground">{workspace.nameHint}</p>}
    {session.members.length > 1 && <>
      <Separator />
      <span className="text-xs text-muted-foreground">成员协议</span>
      <ToggleGroup aria-label="成员协议" orientation="vertical" spacing={1} className="w-full"
        value={[selected.name]} disabled={workspace.saving} onValueChange={names => {
          const member = session.members.find(entry => entry.name === names[0])
          if (member) workspace.selectMember(member.key)
        }}>
        {session.members.map(member => {
          const item = details(member)
          return <ToggleGroupItem key={member.key} value={member.name} aria-label={"查看 " + member.name}
            title={member.name} className="w-full justify-between gap-2 px-2">
            <span className="truncate">{item.protocol}{workspace.changed.includes(member) ? " ·" : ""}</span>
            {item.latency}
          </ToggleGroupItem>
        })}
      </ToggleGroup>
    </>}
  </div>
}
