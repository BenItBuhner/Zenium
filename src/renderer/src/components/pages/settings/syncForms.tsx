import type { JSX } from 'react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { SyncLinkProblem, SyncScope, WebDavSyncCredentials } from '@shared/types'
import { cmd, run } from '@renderer/lib/api'
import { browserStore } from '@renderer/lib/browserStore'
import { qrLayout, qrSymbol, type QrSymbol } from '@renderer/lib/qr'
import { startQrScan } from '@renderer/lib/qrScan'
import {
  SYNC_COPY,
  SYNC_PASSPHRASE_MIN,
  clearSyncSetup,
  joinProblemLine,
  linkProblemLine,
  turnOnSync
} from '@renderer/lib/syncSetup'
import { cn } from '@renderer/lib/utils'
import { V2CheckRow } from '../../extensions/v2'
import { Field, RadioOption, SheetActions, ValidationMessage } from './blocks'
import { useSheetRelayout } from './sheetContext'

/**
 * The forms inside Settings › Sync's sheets (`sync.tsx` builds the rows that open them): the
 * passphrase form of Turn on sync, the first sync's merge question, and Turn off sync's prompt.
 */

/**
 * The passphrase form (§9.12): two secret fields in the platform monospace (§4), the second
 * checked against the first. Too short or unequal is said under the field at fault before
 * anything is sent (§9.12); then the §9.30 busy form while the engine derives the key and reads
 * the folder – fields read-only with their values, the primary busy, Cancel at .4 – and a
 * refusal from the engine clears both fields, gives the first the focus and shows its reason
 * under it. Sync on, the sheet closes (its row is gone from the page with it) and the setup
 * draft is cleared whole – with a server, the app password typed into the form leaves this
 * process's memory here; the engine holds it in the host's secret store from now on.
 */
export function SyncPassphraseForm({
  folder,
  webdav,
  account,
  deviceName,
  scope,
  close
}: {
  folder: string
  /** The WebDAV server and its app password (ID-32): setup goes through the server, not a folder. */
  webdav?: WebDavSyncCredentials
  /** Setup goes through the Zenium account this device signed in to; `folder` is not read. */
  account?: boolean
  deviceName: string
  scope: SyncScope
  close: () => void
}): JSX.Element {
  const [passphrase, setPassphrase] = useState('')
  const [confirm, setConfirm] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<{ field: 'passphrase' | 'confirm'; message: string } | null>(
    null
  )
  const first = useRef<HTMLInputElement>(null)
  const second = useRef<HTMLInputElement>(null)
  // A validation line under a field changes the body's height after the sheet took its detents:
  // it is measured again (not on the first render, which the chassis measures itself), so the
  // actions stay in reach rather than running past the bottom edge.
  const relayout = useSheetRelayout()
  const mounted = useRef(false)
  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true
      return
    }
    relayout()
  }, [error, relayout])
  const submit = (): void => {
    if (busy) return
    if (passphrase.length < SYNC_PASSPHRASE_MIN) {
      setError({ field: 'passphrase', message: SYNC_COPY.tooShort })
      first.current?.focus()
      return
    }
    if (confirm !== passphrase) {
      setError({ field: 'confirm', message: SYNC_COPY.mismatch })
      second.current?.focus()
      return
    }
    setBusy(true)
    setError(null)
    const target = account
      ? { folder: '', transport: 'account' as const }
      : webdav
        ? { folder: '', transport: 'webdav' as const, webdav }
        : { folder }
    void turnOnSync({ ...target, passphrase, deviceName, scope }).then((refusal) => {
      if (refusal === null) {
        clearSyncSetup()
        close()
        return
      }
      setBusy(false)
      setPassphrase('')
      setConfirm('')
      setError({ field: 'passphrase', message: refusal })
      first.current?.focus()
    })
  }
  const field = (
    id: 'passphrase' | 'confirm',
    ref: typeof first,
    value: string,
    onChange: (value: string) => void
  ): JSX.Element => {
    const message = error?.field === id ? error.message : null
    return (
      <Field
        id={`sync-${id}`}
        label={id === 'passphrase' ? SYNC_COPY.passphrase : SYNC_COPY.confirm}
      >
        <input
          ref={ref}
          id={`sync-${id}`}
          className={cn('zen-settings-input zen-v2-field zen-settings-secret')}
          type="password"
          autoComplete="new-password"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          readOnly={busy}
          aria-invalid={message ? true : undefined}
          value={value}
          onChange={(e) => {
            onChange(e.target.value)
            setError(null)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') submit()
          }}
        />
        {message && <ValidationMessage message={message} />}
      </Field>
    )
  }
  return (
    <div
      className="zen-settings-form"
      aria-busy={busy || undefined}
      data-testid="sync-passphrase-form"
    >
      {field('passphrase', first, passphrase, setPassphrase)}
      {field('confirm', second, confirm, setConfirm)}
      <SheetActions
        action={SYNC_COPY.turnOn}
        busy={busy}
        disabled={!passphrase || !confirm}
        onCancel={close}
        onAction={submit}
      />
    </div>
  )
}

/**
 * The first sync's question (§9.23, §9.14): merge, or keep only this device's data – two radio
 * rows, Merge picked, Continue answers `sync.confirmMerge`. Cancel leaves the question standing;
 * its row stays on the page until it is answered.
 */
export function SyncMergeForm({ close }: { close: () => void }): JSX.Element {
  const [merge, setMerge] = useState(true)
  return (
    <div className="zen-settings-form" data-testid="sync-merge-form">
      <div role="radiogroup" aria-label={SYNC_COPY.mergeTitle} className="zen-settings-radio-list">
        <RadioOption
          label={SYNC_COPY.merge}
          description={SYNC_COPY.mergeHint}
          checked={merge}
          onSelect={() => setMerge(true)}
        />
        <RadioOption
          label={SYNC_COPY.replace}
          description={SYNC_COPY.replaceHint}
          checked={!merge}
          onSelect={() => setMerge(false)}
        />
      </div>
      <SheetActions
        action={SYNC_COPY.continue}
        onCancel={close}
        onAction={() => {
          run('sync.confirmMerge', { merge })
          close()
        }}
      />
    </div>
  )
}

/**
 * Turn off sync (§9.23): the prompt's one choice – also removing this device's file from the
 * folder – is a checkbox row (the shared `.zen-v2-checkbox`, 20 on a phone) submitted with the
 * destructive action, never a switch: nothing happens until Turn off. Through the Zenium account
 * the checkbox names the account rather than a folder.
 */
export function SyncDisconnectForm({
  close,
  account
}: {
  close: () => void
  account?: boolean
}): JSX.Element {
  const [wipeRemote, setWipeRemote] = useState(false)
  return (
    <div className="zen-settings-form" data-testid="sync-disconnect-form">
      <V2CheckRow
        label={account ? SYNC_COPY.wipeRemoteAccount : SYNC_COPY.wipeRemote}
        description={SYNC_COPY.wipeRemoteHint}
        checked={wipeRemote}
        onChange={setWipeRemote}
      />
      <SheetActions
        action={SYNC_COPY.turnOffAction}
        destructive
        onCancel={close}
        onAction={() => {
          run('sync.disconnect', { wipeRemote })
          clearSyncSetup()
          close()
        }}
      />
    </div>
  )
}

/**
 * Link a phone or computer (Firefox's "Connect another device", without an account): the code
 * as a QR code for a phone to scan and as text to paste, the way it reaches this computer, and
 * Stop sharing where this computer serves the folder itself. The code is asked for once as the
 * sheet opens (`sync.linkCode` turns sync on first when it is off); its life is an explicit
 * machine – loading, shown, failed – so the sheet never shows a stale or half-made code.
 */
type LinkCodeView =
  | { phase: 'loading' }
  | { phase: 'shown'; code: string; via: 'hub' | 'webdav'; urls: string[] }
  | { phase: 'failed'; reason: 'account' | 'unavailable' | 'failed' }

export function SyncLinkCodeForm({ close }: { close: () => void }): JSX.Element {
  const [view, setView] = useState<LinkCodeView>({ phase: 'loading' })
  const [copied, setCopied] = useState(false)
  const relayout = useSheetRelayout()
  useEffect(() => {
    let live = true
    void cmd('sync.linkCode', undefined).then(
      (result) => {
        if (!live) return
        setView(
          result.ok ? { phase: 'shown', ...result } : { phase: 'failed', reason: result.reason }
        )
      },
      () => live && setView({ phase: 'failed', reason: 'failed' })
    )
    return () => {
      live = false
    }
  }, [])
  useEffect(() => relayout(), [view.phase, relayout])
  const qr = useMemo(() => (view.phase === 'shown' ? qrSymbol(view.code) : null), [view])
  return (
    <div
      className="zen-settings-form zen-sync-link"
      data-testid="sync-link-code"
      data-phase={view.phase}
    >
      {view.phase === 'loading' && <p className="zen-sync-link-note">{SYNC_COPY.linkPreparing}</p>}
      {view.phase === 'failed' && (
        <p className="zen-sync-link-note" data-tone="danger">
          {view.reason === 'account'
            ? SYNC_COPY.linkCodeAccount
            : view.reason === 'unavailable'
              ? SYNC_COPY.linkCodeUnavailable
              : SYNC_COPY.linkCodeFailed}
        </p>
      )}
      {view.phase === 'shown' && (
        <>
          {qr && <QrTile symbol={qr} />}
          <p className="zen-sync-link-note">
            {view.via === 'hub' ? SYNC_COPY.linkCodeHubNote : SYNC_COPY.linkCodeServerNote}
          </p>
          <p className="zen-sync-link-note" data-tone="muted">
            {SYNC_COPY.linkCodeSecret}
          </p>
          <button
            type="button"
            className="zen-v2-button zen-sync-link-copy"
            data-testid="sync-link-copy"
            onClick={() => {
              run('clipboard.writeText', { text: view.code, sensitive: true })
              setCopied(true)
            }}
          >
            {copied ? SYNC_COPY.linkCopied : SYNC_COPY.linkCopy}
          </button>
        </>
      )}
      <SheetActions
        cancel={
          view.phase === 'shown' && view.via === 'hub' ? SYNC_COPY.stopSharing : SYNC_COPY.close
        }
        action={SYNC_COPY.done}
        onCancel={() => {
          if (view.phase === 'shown' && view.via === 'hub') run('sync.stopSharing', undefined)
          close()
        }}
        onAction={close}
      />
    </div>
  )
}

/** A QR symbol at a scannable size, black on white whatever the theme (content, not chrome). */
function QrTile({ symbol }: { symbol: QrSymbol }): JSX.Element {
  const inner = 232
  const box = qrLayout(symbol.size, inner)
  return (
    <div className="zen-sync-link-qr" data-testid="sync-link-qr">
      <svg
        viewBox={`0 0 ${inner} ${inner}`}
        width={inner}
        height={inner}
        shapeRendering="crispEdges"
        role="img"
        aria-label="Link code"
      >
        <rect width={inner} height={inner} fill="#fff" />
        <g transform={`translate(${box.offset} ${box.offset}) scale(${box.scale})`}>
          <path d={symbol.path} fill="#000" />
        </g>
      </svg>
    </div>
  )
}

/**
 * Join with a code: scan the other device's QR code (where the host has a camera) or paste the
 * code, then Link. The form is an explicit machine – editing, linking, failed – and a refusal is
 * said in the page's words under the field (`linkProblemLine`), never the engine's.
 */
type JoinView =
  { phase: 'editing' } | { phase: 'linking' } | { phase: 'failed'; problem: SyncLinkProblem }

export function SyncJoinForm({
  deviceName,
  scope,
  canScan,
  close
}: {
  deviceName: string
  scope: SyncScope
  canScan: boolean
  close: () => void
}): JSX.Element {
  const [code, setCode] = useState('')
  const [view, setView] = useState<JoinView>({ phase: 'editing' })
  const relayout = useSheetRelayout()
  useEffect(() => relayout(), [view.phase, relayout])
  const link = (text: string): void => {
    if (view.phase === 'linking' || !text.trim()) return
    setView({ phase: 'linking' })
    void cmd('sync.link', { code: text, deviceName, scope }).then(
      (result) => {
        if (result.ok) {
          clearSyncSetup()
          close()
          return
        }
        setView({ phase: 'failed', problem: result.problem })
      },
      () => setView({ phase: 'failed', problem: 'unreachable' })
    )
  }
  const busy = view.phase === 'linking'
  return (
    <div className="zen-settings-form" aria-busy={busy || undefined} data-testid="sync-join-form">
      {canScan && (
        <button
          type="button"
          className="zen-v2-button zen-sync-link-scan"
          data-testid="sync-join-scan"
          disabled={busy}
          onClick={() =>
            void startQrScan({
              tabId: null,
              onText: (text) => {
                setCode(text)
                link(text)
              }
            })
          }
        >
          {SYNC_COPY.joinScan}
        </button>
      )}
      <Field id="sync-join-code" label={SYNC_COPY.joinCode}>
        <textarea
          id="sync-join-code"
          className="zen-settings-input zen-v2-field zen-settings-secret zen-sync-join-code"
          rows={3}
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          readOnly={busy}
          placeholder="zenium-link:1:…"
          aria-invalid={view.phase === 'failed' || undefined}
          value={code}
          onChange={(e) => {
            setCode(e.target.value)
            if (view.phase === 'failed') setView({ phase: 'editing' })
          }}
        />
        {view.phase === 'failed' && <ValidationMessage message={linkProblemLine(view.problem)} />}
      </Field>
      <SheetActions
        action={SYNC_COPY.joinAction}
        busy={busy}
        disabled={!code.trim()}
        onCancel={close}
        onAction={() => link(code)}
      />
    </div>
  )
}

/**
 * Add a nearby device (`core/sync/pairing.ts`): this computer waits for a few minutes; when a
 * device knocks, the six digits it should also be showing are drawn large, with Allow and
 * Don't allow. The door's state is the engine's (`SyncStatus.pairing`), so the sheet follows it.
 */
export function SyncPairDoorForm({ close }: { close: () => void }): JSX.Element {
  const door = browserStore.use((s) => s.state?.sync.pairing ?? null)
  const [failed, setFailed] = useState(false)
  const relayout = useSheetRelayout()
  useEffect(() => {
    let live = true
    void cmd('sync.openPairing', undefined).then(
      (result) => live && !result.ok && setFailed(true),
      () => live && setFailed(true)
    )
    return () => {
      live = false
      run('sync.closePairing', undefined)
    }
  }, [])
  const state = failed ? 'failed' : (door?.state ?? 'waiting')
  useEffect(() => relayout(), [state, relayout])
  const note = (text: string, tone?: 'danger' | 'muted'): JSX.Element => (
    <p className="zen-sync-link-note" data-tone={tone}>
      {text}
    </p>
  )
  return (
    <div
      className="zen-settings-form zen-sync-link"
      data-testid="sync-pair-door"
      data-state={state}
    >
      {state === 'failed' && note(SYNC_COPY.nearbyFailedOpen, 'danger')}
      {state === 'waiting' && note(SYNC_COPY.nearbyWaiting)}
      {state === 'confirm' && door && (
        <>
          {note(SYNC_COPY.nearbyConfirm(door.peerName ?? 'A device'))}
          {note(SYNC_COPY.nearbyCompare, 'muted')}
          <PairingDigits code={door.code ?? ''} />
        </>
      )}
      {state === 'sending' && note(SYNC_COPY.nearbySending)}
      {state === 'done' && note(SYNC_COPY.nearbyPaired)}
      {state === 'closed' &&
        note(
          door?.closedBecause === 'attempts' ? SYNC_COPY.nearbyAttempts : SYNC_COPY.nearbyClosed
        )}
      {state === 'confirm' ? (
        <SheetActions
          cancel={SYNC_COPY.nearbyDeny}
          action={SYNC_COPY.nearbyAllow}
          onCancel={() => run('sync.decidePairing', { allow: false })}
          onAction={() => run('sync.decidePairing', { allow: true })}
        />
      ) : (
        <SheetActions
          cancel={SYNC_COPY.close}
          action={SYNC_COPY.done}
          busy={state === 'sending'}
          onCancel={close}
          onAction={close}
        />
      )}
    </div>
  )
}

/** The six digits, large and spaced, for the user to compare across two screens. */
function PairingDigits({ code }: { code: string }): JSX.Element {
  return (
    <p
      className="zen-sync-pair-code"
      data-testid="sync-pair-code"
      aria-label={code.split('').join(' ')}
      style={{
        fontSize: '2.25rem',
        fontWeight: 600,
        letterSpacing: '0.12em',
        textAlign: 'center',
        fontVariantNumeric: 'tabular-nums',
        margin: '12px 0'
      }}
    >
      {code}
    </p>
  )
}

/**
 * Find a nearby computer: the search starts as the sheet opens, the computers found are listed
 * to pick from, then the six digits to compare with the computer's screen while the user
 * presses Allow there. Every step is the engine's (`SyncStatus.joining`).
 */
export function SyncNearbyForm({
  deviceName,
  scope,
  close
}: {
  deviceName: string
  scope: SyncScope
  close: () => void
}): JSX.Element {
  const joining = browserStore.use((s) => s.state?.sync.joining ?? null)
  const relayout = useSheetRelayout()
  useEffect(() => {
    run('sync.findNearby', undefined)
    return () => run('sync.cancelJoin', undefined)
  }, [])
  const state = joining?.state ?? 'searching'
  useEffect(() => relayout(), [state, joining?.nearby.length, relayout])
  const peer = joining?.peerName ?? 'your computer'
  const note = (text: string, tone?: 'danger' | 'muted'): JSX.Element => (
    <p className="zen-sync-link-note" data-tone={tone}>
      {text}
    </p>
  )
  return (
    <div className="zen-settings-form zen-sync-link" data-testid="sync-nearby" data-state={state}>
      {state === 'searching' && note(SYNC_COPY.nearbySearching)}
      {state === 'found' && joining && (
        <>
          {note(SYNC_COPY.nearbyPick)}
          <div role="list" className="zen-sync-nearby-list">
            {joining.nearby.map((door) => (
              <button
                key={door.url}
                type="button"
                role="listitem"
                className="zen-v2-button zen-sync-nearby-row"
                data-testid="sync-nearby-row"
                style={{ display: 'block', width: '100%', marginBottom: 8, textAlign: 'start' }}
                onClick={() => run('sync.joinNearby', { url: door.url, deviceName, scope })}
              >
                {door.name}
              </button>
            ))}
          </div>
        </>
      )}
      {state === 'connecting' && note(SYNC_COPY.nearbyConnecting(peer))}
      {state === 'confirm' && joining && (
        <>
          {note(SYNC_COPY.nearbyCheck(peer))}
          <PairingDigits code={joining.code ?? ''} />
        </>
      )}
      {state === 'linking' && note(SYNC_COPY.nearbyLinking)}
      {state === 'done' && note(SYNC_COPY.nearbyDone(peer))}
      {state === 'failed' && joining?.problem && note(joinProblemLine(joining.problem), 'danger')}
      <SheetActions
        cancel={state === 'failed' ? SYNC_COPY.nearbySearchAgain : SYNC_COPY.close}
        action={SYNC_COPY.done}
        busy={state === 'linking'}
        onCancel={() => {
          if (state === 'failed') run('sync.findNearby', undefined)
          else close()
        }}
        onAction={() => {
          if (state === 'done') clearSyncSetup()
          close()
        }}
      />
    </div>
  )
}
