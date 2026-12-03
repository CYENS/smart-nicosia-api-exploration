import { CopyIcon, PlayIcon } from "lucide-react"
import { useRef, useState, type ReactNode } from "react"
import { toast } from "sonner"

import { UnlockButton } from "@/components/admin/unlock"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { number, replayCollectionCall, useCollectors, type CollectionRequest, type ReplayResponse } from "@/lib/collectors"

const JSON_TOKENS = /("(?:[^"\\]|\\.)*")(\s*:)?|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|\b(?:true|false|null)\b/g

function highlightJson(preview: string) {
  const parts: ReactNode[] = []
  let offset = 0
  for (const match of preview.matchAll(JSON_TOKENS)) {
    const [token, quoted, colon] = match
    const color = colon ? "text-chart-2" : quoted ? "text-chart-3" : "text-chart-4"
    parts.push(
      preview.slice(offset, match.index),
      <span key={match.index} className={color}>{quoted ?? token}</span>,
    )
    if (colon) parts.push(colon)
    offset = match.index + token.length
  }
  return [...parts, preview.slice(offset)]
}

export function CallRequest({ request, runId, index }: {
  request: CollectionRequest; runId: number; index: number
}) {
  const admin = useCollectors((s) => s.report?.admin)
  const replayButton = useRef<HTMLButtonElement>(null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<ReplayResponse | null>(null)

  async function copyCurl() {
    try {
      await navigator.clipboard.writeText(request.curl)
      toast.success("cURL command copied")
    } catch {
      toast.error("The clipboard is unavailable. Select and copy the command above.")
    }
  }

  async function replay() {
    if (pending || !admin?.unlocked) return
    setPending(true)
    setError(null)
    setResult(null)
    try {
      setResult(await replayCollectionCall(runId, index))
    } catch (error) {
      setError(error instanceof Error ? error.message : "The request couldn't be replayed.")
    } finally {
      setPending(false)
    }
  }

  return (
    <div className="flex min-w-0 flex-col gap-3 border-t border-border bg-card/50 px-3 py-3 text-sm">
      <dl className="grid min-w-0 gap-2">
        <div>
          <dt className="text-xs text-muted-foreground">Source website</dt>
          <dd>
            <a href={request.website} target="_blank" rel="noreferrer"
              className="rounded-sm text-sodium underline underline-offset-2 focus-visible:ring-2 focus-visible:ring-sodium focus-visible:outline-none">
              {request.host}
            </a>
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Request URL</dt>
          <dd className="select-text wrap-anywhere">{request.url}</dd>
        </div>
      </dl>
      {request.reconstructed && (
        <p className="text-xs text-muted-foreground">
          Reconstructed from the saved arguments and current collector settings.
        </p>
      )}
      <div className="flex flex-col gap-1">
        <p className="text-xs text-muted-foreground">cURL command</p>
        <pre className="rounded-md border bg-night p-2 font-mono text-xs leading-relaxed whitespace-pre-wrap wrap-anywhere select-text">{request.curl}</pre>
        {request.custom_ca && (
          <p className="text-xs text-muted-foreground">The collector used a custom CA file. Add your CA path to run the command locally.</p>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="sm" onClick={() => void copyCurl()}>
          <CopyIcon data-icon="inline-start" />
          Copy cURL
        </Button>
        {admin?.unlocked ? (
          <Button ref={replayButton} variant="secondary" size="sm" aria-disabled={pending || undefined}
            onClick={() => void replay()}>
            {pending ? <Spinner data-icon="inline-start" /> : <PlayIcon data-icon="inline-start" />}
            {pending ? "Replaying…" : "Replay request"}
          </Button>
        ) : admin?.configured ? (
          <UnlockButton label="Unlock replay" what="Replaying a request sends a new GET to the source."
            onUnlocked={() => requestAnimationFrame(() => replayButton.current?.focus())} />
        ) : admin && (
          <span className="text-xs text-muted-foreground">Replay needs an admin password on this server.</span>
        )}
      </div>
      {admin?.unlocked && (
        <div className="empty:hidden" aria-live="polite" aria-busy={pending}>
          {error && <p className="text-sm text-signal">{error}</p>}
          {result && (
            <div className="flex flex-col gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <h4 className="font-medium">Replay response</h4>
                <Badge variant={result.status < 300 ? "secondary" : "destructive"}>HTTP {result.status}</Badge>
                <span className="text-xs text-muted-foreground">
                  {result.content_type} · {number(result.duration_ms)} ms
                  {result.entries !== null && ` · ${number(result.entries)} entries`}
                </span>
              </div>
              <pre tabIndex={0} aria-label="Response body preview"
                className="max-h-80 overflow-y-auto rounded-md border bg-night p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap wrap-anywhere focus-visible:ring-2 focus-visible:ring-sodium focus-visible:outline-none">
                <code>
                  {result.preview_format === "json"
                    ? highlightJson(result.preview)
                    : result.preview || "Empty response body."}
                </code>
              </pre>
              {result.preview_truncated && <p className="text-xs text-muted-foreground">Showing the start of the response body.</p>}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
