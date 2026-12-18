import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { ProxyNodeDetails, type ProxyNodeDetailsProps } from "./ProxyNodeDetails";

export function ProxyNodeInfoDialog({ workspace, delaySampleFor }: ProxyNodeDetailsProps) {
  return (
    <Dialog open={Boolean(workspace.session)} onOpenChange={open => { if (!open) workspace.close(); }}>
      <DialogContent className="flex max-h-[calc(100dvh-1rem)] flex-col overflow-hidden sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="truncate pr-7" title={workspace.session?.label}>{workspace.session?.label}</DialogTitle>
          <DialogDescription className="sr-only">查看节点 IP，编辑所选成员的名称和地区</DialogDescription>
        </DialogHeader>
        <ProxyNodeDetails workspace={workspace} delaySampleFor={delaySampleFor} />
        {workspace.error && <Alert>
          <AlertDescription>{workspace.error}
            {workspace.retry && <Button variant="outline" size="sm" onClick={workspace.retry}>重新读取</Button>}
            {workspace.confirmVersion && <Button variant="outline" size="sm" onClick={workspace.confirmVersion}>确认继续编辑</Button>}
          </AlertDescription>
        </Alert>}
        <DialogFooter className="flex-row justify-end">
          <Button variant="outline" onClick={() => workspace.close(true)} disabled={workspace.saving}>取消</Button>
          {workspace.canKeep && <Button variant="outline" onClick={() => workspace.close()} disabled={workspace.saving}>保留草稿并关闭</Button>}
          <Button onClick={() => void workspace.save()} disabled={!workspace.canSave}>
            {workspace.saving && <Spinner data-icon="inline-start" />}{workspace.saveLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
