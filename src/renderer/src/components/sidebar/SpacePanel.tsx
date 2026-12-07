import type { CSSProperties, FocusEvent as ReactFocusEvent, JSX, Ref } from 'react'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Brush, ChevronDown, ChevronRight, Plus, VenetianMask } from 'lucide-react'
import type { Folder, SavedGroupTab, Space, Tab, UIState } from '@shared/types'
import { DEFAULT_CONTAINER_ID, PRIVATE_CONTAINER_ID } from '@shared/types'
import { getHost } from '@shared/url'
import { useFadeEdges } from '@renderer/hooks/useFadeEdges'
import { run } from '@renderer/lib/api'
import { contextMenuAnchor } from '@renderer/lib/menuKeys'
import { dropStore, listMotions } from '@renderer/lib/drag'
import { viewportStore } from '@renderer/lib/formFactor'
import { openGroupEditor } from '@renderer/lib/groupEditor'
import { groupColorVars, groupsOf } from '@renderer/lib/groups'
import { groupRowOf, isPrivateGroup, regularMembers } from '@renderer/lib/groupRows'
import { SlideMotion } from '@renderer/lib/motion/slide'
import { privateInTabs, tabsOnPane } from '@renderer/lib/privateTabs'
import {
  isPrivateWindow,
  pinnedOf,
  regularOf,
  rowKey,
  stripRows,
  type StripRow
} from '@renderer/lib/selectors'
import { hint, useHint } from '@renderer/lib/shortcuts'
import { stripFocusIn, stripFocusOut, stripKeyDown, useStripTabIndex } from '@renderer/lib/tabStrip'
import { STRIP_FADE, type StripSlot } from '@renderer/lib/tabStripLayout'
import { uiStore } from '@renderer/lib/ui'
import { cn } from '@renderer/lib/utils'
import { GroupGlyph } from '../GroupGlyph'
import { SpaceGlyph } from '../SpaceGlyph'
import { useLongPress } from '../phone/useLongPress'
import { TOOLBAR_STROKE, V2_TRAILING_GLYPH } from '../v2/controls'
import { Favicon, type FaviconSource } from './Favicon'
import { watchGutter } from './listGutter'
import { ENTER_BATCH, ListMotionContext } from './listMotion'
import { SlideSnapshot } from './SlideSnapshot'
import { SplitGroupRow } from './SplitGroupRow'
import { useStripAxis } from './stripAxis'
import { TabItem } from './TabItem'
import { TabSet } from './TabSet'
import { useActiveRowInView } from './useActiveRowInView'
import { useGroupFold } from './useGroupFold'
import { useRailFlyoutOut } from './useRailFlyout'

interface Props {
  state: UIState
  space: Space
  isActive: boolean
  compact: boolean
}

/** One space's tab list: space header, pinned tabs, separator, folders + regular tabs, new tab. */
export function SpacePanel({ state, space, isActive, compact }: Props): JSX.Element {
  const drag = uiStore.use((s) => s.drag)
  const dropKey = dropStore.use((s) => s.key)
  const zones = dropStore.use((s) => s.zones)
  // On a host that keeps private browsing in tabs (the tablet) the space holds its private tabs
  // among the regular ones, and this panel is the sidebar's REGULAR pose (`sidebarPose`): it
  // lists the space's regular tabs and never a private one – no row, no title, no count, no
  // hint that one exists (the project-context rule: private browsing leaks nothing outside its
  // mode; W4-11). The private tabs are the private pose's (`PrivatePanel`), on while one is in
  // view. The desktop's regular spaces hold no private tab (a private window's live in its own
  // space, and that window's panel is private mode itself, listing them whole), so its rows
  // are as they were.
  const mixed = privateInTabs(state)
  const pinned = mixed ? tabsOnPane(pinnedOf(state, space), 'tabs') : pinnedOf(state, space)
  // The space's unpinned tabs as the space holds them, private ones included: what says which
  // of its groups are private.
  const live = regularOf(state, space)
  const regular = mixed ? tabsOnPane(live, 'tabs') : live
  // The space's groups as rows. This panel is a REGULAR surface (a private window's is private
  // mode itself, and lists its own groups whole): a PRIVATE group (`isPrivateGroup` – private
  // tabs alone live in it, nothing saved) is no row of it, so no private group's existence or
  // name shows outside private mode, and a group's private members are not its rows or its
  // count here (the Groups pane's rule).
  const regularSurface = !isPrivateWindow(state)
  const liveOf = (folderId: string): Tab[] => live.filter((t) => t.folderId === folderId)
  const membersOf = (folderId: string): Tab[] =>
    regularSurface ? regularMembers(liveOf(folderId)) : liveOf(folderId)
  const folders = groupsOf(state, space.id).filter(
    (f) => !regularSurface || !isPrivateGroup(f, liveOf(f.id))
  )
  const listed = new Set(folders.map((f) => f.id))
  const loose = regular.filter((t) => !t.folderId || !listed.has(t.folderId))
  const activeTabId = space.activeTabId
  const showSeparator = state.settings.showTabSeparator && (pinned.length > 0 || regular.length > 0)
  // The collapsed rail's flyout (tabs-03, §9.20's cascade) lays the rail's own rows out in their
  // expanded form; the separator keeps the rail's form there – the line alone, no brush row –
  // so no row moves under the pointer that opened it (the brush's 20 would push every row
  // below the line down by 19). The flyout's Close Unpinned Tabs is the space menu's.
  const railOut = useRailFlyoutOut()
  // The list's edge fades are the strip's (§9.37: 24): one depth for the tab list on both axes.
  const fade = useFadeEdges<HTMLDivElement>({ axis: 'y', size: STRIP_FADE })

  // The rows' motion (design-language §7, v2 §11.4): neighbours slide open for a lifted row, rows
  // whose slot moved spring there, new rows grow into their slot, closed rows shrink out of it
  // as the neighbours close the gap (MOT-33). One per panel, keyed by its scroller so
  // lib/drag.ts finds it from a row.
  const [motion] = useState(
    () => new SlideMotion('y', { enter: true, leave: true, batch: ENTER_BATCH })
  )
  useEffect(() => () => motion.dispose(), [motion])
  const scrollerEl = useRef<HTMLDivElement | null>(null)
  const scroller = useCallback(
    (el: HTMLDivElement | null) => {
      scrollerEl.current = el
      const teardown = fade(el)
      motion.setScroller(el)
      if (el) listMotions.set(el, motion)
      const gutter = el ? watchGutter(el) : null
      return () => {
        if (typeof teardown === 'function') teardown()
        gutter?.()
        motion.setScroller(null)
      }
    },
    [fade, motion]
  )
  // The New Tab row under the list follows its layout (MOT-33's foot): a row grown into the list
  // or shrunk out of it above it, it glides from where it stood on the rows' spring.
  const newTab = useCallback(
    (el: HTMLButtonElement | null) => motion.follow('foot:new-tab', el),
    [motion]
  )
  const orderKey = [
    space.pinnedCollapsed ? 'c' : 'o',
    ...pinned.map((t) => t.id),
    ...folders.map((f) => `${f.id}${f.collapsed ? '-' : '+'}`),
    ...regular.map((t) => `${t.id}${t.folderId ?? ''}`)
  ].join('|')
  useLayoutEffect(() => {
    // The row whose ghost is still gliding into its slot is placed, not animated. The rows also
    // glide when a drop zone above the panel takes its room (`zones`), rather than jumping. The
    // flip is read against the list as it stood just before this commit (`SlideSnapshot`, on
    // the same dependencies).
    motion.flip(uiStore.get().drag?.tabId ?? null, isActive)
  }, [motion, orderKey, isActive, zones])
  // After the flip: the active row's resting box is read with its glide taken off (BUG-008).
  useActiveRowInView(scrollerEl, motion, activeTabId, isActive)

  const pinnedHeaderKey = `header:${space.id}`
  const activePinnedHidden = space.pinnedCollapsed && pinned.some((t) => t.id === activeTabId)

  return (
    <ListMotionContext.Provider value={motion}>
      {/* The panels of the other spaces are off to the side: out of the tab order and the
          accessibility tree (`inert`) until the strip slides them in. The panel is the list's
          column: the scroller of rows, then its foot – the New Tab row and the empty room under
          it – outside the scroller (tabs-28), so the row stays in view however long the list
          (Zen's, Edge's, the strip's + fixed at its end, §9.37); the scroller takes no more room
          than its rows, so with a short list the foot stands right under the last row as
          before, and with a long one the rows scroll between the fades and the row holds. */}
      <div
        className="flex h-full w-full shrink-0 flex-col"
        data-tab-panel
        data-active={isActive}
        aria-hidden={!isActive}
        inert={!isActive}
        onContextMenu={(e) => {
          // The strip's own menu on its empty space (tabs-35, BUG-049): the room below the
          // rows, the gaps between them, the list's padding. A row, header or the New Tab
          // row that opened its own menu has claimed the event by now.
          if (e.isDefaultPrevented()) return
          e.preventDefault()
          run('newtab.contextMenu', contextMenuAnchor(e))
        }}
      >
        <SlideSnapshot motion={motion} deps={[orderKey, isActive, zones]} />
        {/* The rows' scroller: §9.20's overlay scrollbar (the chassis rule on every scroller of
            a mouse's chrome – the 8 gutter, the 6 pill in the window's ink; nothing to state
            here), the wheel's, and the strip's 24 fades at its edges. Positioned: a closed row's
            picture is drawn in a layer of its content while it shrinks (`SlideMotion.leave`),
            under the fades, scrolling with the rows. */}
        <div
          ref={scroller}
          data-tab-scroller
          data-active={isActive}
          className="relative flex min-h-0 shrink flex-col overflow-y-auto overflow-x-hidden px-2"
          onDoubleClick={(e) => {
            // Chrome's title-bar double-click on the strip's empty room (tabs-47,
            // shortcuts-menus-94): maximise / restore, or the Mac's own choice. The list's
            // padding is the scroller's own; a row's double-click (a pinned tab's rename) is
            // the row's.
            if (e.target === e.currentTarget) run('window.captionDoubleClick', undefined)
          }}
        >
          {/* The space's lists (a11y-07, a11y-31, a11y-02): the pinned header and its rows, the
              folder headers and their rows, the loose rows. Each run of rows is a vertical
              tablist of its own – a tablist holds tabs alone (ARIA), so the headers, which are
              buttons, stand between the lists rather than in one – and the strip's keyboard
              (lib/tabStrip.ts) walks them all as one; the New Tab button is the strip's next
              control after them. */}
          <div className="flex flex-col">
            {/* Zen's workspace indicator: the space's name heads its list whether or not it
                has pinned tabs, so the user always knows which space they are in. */}
            {pinned.length === 0 && (
              <SpaceHeader space={space} compact={compact} fallback={false} hasPinned={false} />
            )}
            {pinned.length > 0 && (
              <>
                <SpaceHeader
                  space={space}
                  compact={compact}
                  fallback={activePinnedHidden}
                  hasPinned
                />
                {!space.pinnedCollapsed && (
                  <div
                    className="relative flex flex-col gap-0.5"
                    data-tab-list="pinned"
                    {...tablistProps(`${space.name} pinned tabs`)}
                  >
                    <TabSet tabs={pinned}>
                      {stripRows(pinned, state.splitGroups).map((row) => (
                        <StripRowItem
                          key={rowKey(row)}
                          row={row}
                          activeTabId={activeTabId}
                          compact={compact}
                          parent={pinnedHeaderKey}
                        />
                      ))}
                    </TabSet>
                  </div>
                )}
              </>
            )}
            {showSeparator && (
              <div className="group/sep relative my-1.5 flex items-center gap-2 px-1">
                <div className="h-px flex-1 bg-[var(--zen-border)]" />
                {regular.length > 0 && !compact && !railOut && (
                  // Pointer-only (it shows on hover); the keyboard has the space menu's
                  // "Close Unpinned Tabs" and the action's shortcut.
                  <button
                    type="button"
                    tabIndex={-1}
                    className="zen-toolbar-button h-5 w-5 opacity-0 group-hover/sep:opacity-70"
                    aria-label={hint('Clear unpinned tabs', state, 'space.closeUnpinned')}
                    data-tooltip={hint('Clear unpinned tabs', state, 'space.closeUnpinned')}
                    onClick={() => run('space.closeUnpinned', { spaceId: space.id })}
                  >
                    <Brush className="h-3 w-3" />
                  </button>
                )}
                {/* Pinning by drag: the separator is the target, over its own margins, so nothing
                    in the list moves when a drag starts (an appearing zone would shift the rows). */}
                {drag && (
                  <DropZone
                    dropKey={`section:pinned:${space.id}`}
                    activeKey={dropKey}
                    label="Pin here"
                    overlay
                  />
                )}
              </div>
            )}
            <div className="flex flex-col gap-0.5">
              {folders.map((folder) => (
                <FolderRow
                  key={folder.id}
                  folder={folder}
                  tabs={membersOf(folder.id)}
                  activeTabId={activeTabId}
                  compact={compact}
                  dropKey={dropKey}
                  dragging={Boolean(drag)}
                  live={Boolean(state.liveFolders[folder.id])}
                  liveError={state.liveFolders[folder.id]?.lastError ?? null}
                  splitGroups={state.splitGroups}
                />
              ))}
              {/* The loose rows' list is the drag's "regular" list (lib/drag.ts): the rows are
                  its children, and the empty space under the panel is its tail. With no rows
                  there is no list (an empty one would take the column's gap). */}
              {loose.length > 0 && (
                <div
                  className="flex flex-col gap-0.5"
                  data-tab-list="regular"
                  {...tablistProps(`${space.name} tabs`)}
                >
                  <TabSet tabs={loose}>
                    {stripRows(loose, state.splitGroups).map((row) => (
                      <StripRowItem
                        key={rowKey(row)}
                        row={row}
                        activeTabId={activeTabId}
                        compact={compact}
                      />
                    ))}
                  </TabSet>
                </div>
              )}
            </div>
          </div>
        </div>
        {/* The list's foot at the rows' width (`.zen-list-foot`): the rows' inset, and the
            scrollbar's gutter, while the list overflows, given back on the right
            (`--zen-list-gutter`, `watchGutter`) so the New Tab row's box stays the rows' box and
            nothing steps out under the bar. It takes the column's spare room (`grow`) and none
            of the rows' (`shrink-0`): the scroller alone gives way when the list is long. */}
        <div
          className="zen-list-foot flex shrink-0 grow flex-col pb-1"
          data-strip-foot
          onDoubleClick={(e) => {
            // The foot's own padding is the strip's empty room too (tabs-47).
            if (e.target === e.currentTarget) run('window.captionDoubleClick', undefined)
          }}
        >
          <NewTabButton
            ref={newTab}
            compact={compact}
            spaced={folders.length > 0 || regular.length > 0}
            dropInto={dropKey === `newtab:${space.id}`}
          />
          <div
            className="relative min-h-6 flex-1"
            data-strip-empty
            onDoubleClick={() => run('window.captionDoubleClick', undefined)}
          >
            {drag && <DropZone dropKey={`section:regular:${space.id}`} activeKey={dropKey} tall />}
          </div>
        </div>
      </div>
    </ListMotionContext.Provider>
  )
}

/** The attributes of one run of rows as a tablist named `label` along `orientation`. */
const tablistProps = (
  label: string,
  orientation: 'vertical' | 'horizontal' = 'vertical'
): { role: 'tablist'; 'aria-orientation': 'vertical' | 'horizontal'; 'aria-label': string } => ({
  role: 'tablist',
  'aria-orientation': orientation,
  'aria-label': label
})

/**
 * One row of a tab list: a tab's own row, or a split group's row (§9.35). The horizontal strip
 * (§9.37) lays the same rows along the caption band and passes each its trailing `slot`; the
 * sidebar's private pose (`PrivatePanel`) lists the private session's rows with it, flat.
 */
export function StripRowItem({
  row,
  activeTabId,
  compact,
  indent,
  parent,
  slot
}: {
  row: StripRow
  activeTabId: string | null
  compact: boolean
  indent?: boolean
  parent?: string
  slot?: (tab: Tab, active: boolean) => StripSlot
}): JSX.Element {
  if (row.kind === 'tab') {
    const active = row.tab.id === activeTabId
    return (
      <TabItem
        tab={row.tab}
        active={active}
        compact={compact}
        indent={indent}
        parent={parent}
        slot={slot?.(row.tab, active)}
      />
    )
  }
  return (
    <SplitGroupRow
      group={row.group}
      anchor={row.anchor}
      tabs={row.tabs}
      activeTabId={activeTabId}
      compact={compact}
      indent={indent}
      parent={parent}
    />
  )
}

/**
 * The pinned section's header: the space's name, folding its pinned rows. A strip item
 * (lib/tabStrip.ts): Enter, Space, Left and Right fold and unfold it; `fallback` makes it the
 * strip's tab stop while it hides the active row. A row of the strip (§5's 32, radius 8, the
 * window hover fill) with the name as §4's small label – 13/600, the sidebar "Space" form – in
 * full ink: a Space's name in the strip is a name, never deemphasised (§9.29).
 */
function SpaceHeader({
  space,
  compact,
  fallback,
  hasPinned
}: {
  space: Space
  compact: boolean
  fallback: boolean
  /** The space has pinned tabs for the header to fold; without, it only names the space. */
  hasPinned: boolean
}): JSX.Element {
  const key = `header:${space.id}`
  const tabIndex = useStripTabIndex(key, fallback)
  return (
    <button
      type="button"
      className="zen-space-header mb-1 flex h-[var(--zen-tab-row)] w-full items-center gap-2 rounded-lg px-2 text-[13px] font-semibold text-[var(--zen-fg)]"
      data-tooltip={
        hasPinned
          ? space.pinnedCollapsed
            ? 'Show pinned tabs'
            : 'Collapse pinned tabs'
          : undefined
      }
      aria-label={hasPinned ? `${space.name} pinned tabs` : space.name}
      aria-expanded={hasPinned ? !space.pinnedCollapsed : undefined}
      data-strip-item={key}
      data-space-header-empty={hasPinned ? undefined : ''}
      tabIndex={tabIndex}
      onFocus={stripFocusIn}
      onBlur={stripFocusOut}
      onKeyDown={stripKeyDown}
      onClick={() => {
        if (hasPinned) run('space.togglePinnedCollapsed', { spaceId: space.id })
      }}
      onContextMenu={(e) => {
        e.preventDefault()
        run('space.contextMenu', { spaceId: space.id, ...contextMenuAnchor(e) })
      }}
    >
      <SpaceGlyph icon={space.icon} size={14} />
      {!compact && (
        <span className="zen-space-header-name min-w-0 flex-1 truncate text-left">
          {space.name}
        </span>
      )}
      {!compact &&
        hasPinned &&
        (space.pinnedCollapsed ? (
          <ChevronRight className={V2_TRAILING_GLYPH} />
        ) : (
          <ChevronDown className={V2_TRAILING_GLYPH} />
        ))}
    </button>
  )
}

/**
 * A drop target that takes no room of its own: `tall` fills the empty space under the rows,
 * `overlay` covers the separator and its margins. Both light up (fill, inset outline, label)
 * only while the pointer is over them.
 */
function DropZone({
  dropKey,
  activeKey,
  label,
  tall,
  overlay
}: {
  dropKey: string
  activeKey: string | null
  label?: string
  tall?: boolean
  overlay?: boolean
}): JSX.Element {
  const active = activeKey === dropKey
  return (
    <div
      data-drop={dropKey}
      data-drop-into={active || undefined}
      className={cn(
        'absolute z-10 flex items-center justify-center rounded-lg text-[11px] text-[var(--v2-control-text-deemphasized)]',
        tall && 'inset-0',
        overlay && 'inset-x-0 -inset-y-1.5'
      )}
    >
      {label && active ? label : null}
    </div>
  )
}

/**
 * The New Tab row under the list; `spaced` keeps the list's 2 px gap above it when it has rows.
 * An address dragged from outside opens in a new tab at the end of the list when dropped on it
 * (lib/dnd.ts, `data-new-tab`), and the button shows it will (§9.4). In the horizontal strip
 * (§9.37) it is a 28 `zen-toolbar-button` 4 after the last tab (`button`), the same event, the
 * same menu and the same drop. On the sidebar's private pose it is New Private Tab (the
 * overview's private new-tab card, INC-01): the mask for its glyph, asking for a tab of the
 * private container (`pane`). The strip passes its axis and the tablet its pane: the horizontal
 * layout is the desktop's, the poses the tablet's, so no button is both. The sidebar's row hands
 * its element to the list's motion (`ref`): it follows the rows' layout (`SlideMotion.follow`).
 */
export function NewTabButton({
  ref,
  compact,
  spaced,
  dropInto,
  button,
  pane = 'tabs'
}: {
  ref?: Ref<HTMLButtonElement>
  compact: boolean
  spaced: boolean
  dropInto: boolean
  /** The strip's 28 icon button rather than the sidebar's row. */
  button?: boolean
  pane?: 'tabs' | 'private'
}): JSX.Element {
  const isPrivate = pane === 'private'
  const label = isPrivate ? 'New Private Tab' : 'New Tab'
  const hinted = useHint('New Tab', 'tab.new')
  return (
    <button
      ref={ref}
      type="button"
      className={cn(
        button
          ? 'zen-toolbar-button zen-no-drag shrink-0'
          : ['zen-tab text-[var(--zen-fg)]', compact && 'justify-center px-0', spaced && 'mt-0.5']
      )}
      data-new-tab
      data-strip-new-tab={button || undefined}
      data-drop-into={dropInto || undefined}
      data-tooltip={isPrivate ? label : hinted}
      aria-label={button ? label : compact ? (isPrivate ? label : hinted) : undefined}
      onClick={() =>
        window.dispatchEvent(
          new CustomEvent('zen-new-tab', {
            detail: isPrivate ? { containerId: PRIVATE_CONTAINER_ID } : {}
          })
        )
      }
      onContextMenu={(e) => {
        e.preventDefault()
        run('newtab.contextMenu', contextMenuAnchor(e))
      }}
    >
      {isPrivate ? (
        <VenetianMask className="h-4 w-4 shrink-0" />
      ) : (
        <Plus className="h-4 w-4 shrink-0" strokeWidth={button ? TOOLBAR_STROKE : undefined} />
      )}
      {!compact && !button && <span>{label}</span>}
    </button>
  )
}

interface FolderRowProps {
  folder: Folder
  tabs: Tab[]
  activeTabId: string | null
  compact: boolean
  dropKey: string | null
  dragging: boolean
  /** Zen Live Folder: contents come from GitHub / RSS / a REST API. */
  live: boolean
  liveError: string | null
  splitGroups: UIState['splitGroups']
  /** The horizontal strip's trailing slot for each member row (§9.37). */
  slot?: (tab: Tab, active: boolean) => StripSlot
}

/**
 * A group's header and its member rows. In the sidebar the header is a folder row – the group's
 * glyph, name, count, chevron – with the members indented beneath it; on the tablet the
 * full-width group row (§9.36). In the horizontal strip (§9.37, the list's axis `x`) the header
 * is the group's chip – 32 tall at radius 8, the one group glyph (`GroupGlyph`, §9.37: the 16 box,
 * the 10 colour dot, the 10 ring at a 2 stroke of a saved group, or the folder's own icon), the name at
 * 13/600 – ahead of its members, and the group's colour runs as one continuous 2 px line in the
 * band's top inset from the chip's start to the last member's end, bridging the gaps
 * (`.zen-strip-group-line` on the shell, never a dash per pill), wearing the colour as the §9.14
 * pair (`groupColorVars`, `data-group-rgb`) so the theme's pick recolours it with the glyph's
 * dot; the fold runs the shell's width on the spring. A SAVED group (TAB-16: its tabs closed,
 * its pages kept) is its chip alone along
 * the band – the ring, the name, the count of its pages as the aside – and a press on it opens
 * the folder (`folder.open`), as the tablet's saved row does; its menu is the folder's.
 */
export function FolderRow({
  folder,
  tabs,
  activeTabId,
  compact,
  dropKey,
  dragging,
  live,
  liveError,
  splitGroups,
  slot
}: FolderRowProps): JSX.Element {
  const horizontal = useStripAxis() === 'x'
  const renaming = uiStore.use((s) => s.renamingFolderId === folder.id)
  const editing = uiStore.use((s) => s.groupEditor?.folderId === folder.id)
  // The tablet's row (TABLET-04, v2 §9.36): the group as a full-width 44 row like Zen's folder –
  // the colour dot or the saved ring in the glyph slot, the name, the count as a 13 aside, the
  // chevron trailing, the tabs indented beneath while open – the phone overview's own group
  // header on the sidebar's grid; the fold on a spring (`useGroupFold`), the chevron turning
  // with it – one glyph rotated 90° on the fold's progress, the same value as the height
  // (§9.36 as amended; the lead's #398 ruling binds both hosts); a SAVED group – its tabs
  // closed, its pages kept (TAB-16) – as a row whose tap opens it.
  //
  // The desktop's row (TAB-16's desktop half, tabs-15): Zen's folder header on §5's 32 row, the
  // group's colour in the glyph slot alone – the same dot, saved ring or own icon as the tablet's
  // (`GroupGlyph`) – and the rows' 20 px indent as the bracket that says which rows are the
  // folder's (§9.36: no group line down the block, no fill across the row); the count as the
  // tablet row's 13 tabular aside at 69%, folded and open alike – the tabs it holds, or the
  // pages a saved one keeps; a SAVED folder stays in the strip as a saved group, a disclosure
  // like any folder whose rows, while it is unfolded, are the pages it kept (`SavedPageRow`),
  // and whose menu and editor open it. Its fold is the tablet's spring (`useGroupFold`, §9.36
  // as amended): the block's height on SPRING_GENTLE with the rows it had – tabs or pages –
  // kept drawn until the spring rests, the cut under reduced motion (§11.3).
  const tablet = viewportStore.use((v) => v.formFactor === 'tablet')
  const row = groupRowOf(folder, tabs)
  const saved = row.kind === 'saved'
  const lastClick = useRef(0)
  const collapsedBeforeClick = useRef(folder.collapsed)
  const containsActive = tabs.some((t) => t.id === activeTabId)
  const isDropTarget = dropKey === `folder:${folder.id}`
  const toggle = (): void =>
    run('folder.update', { folderId: folder.id, patch: { collapsed: !folder.collapsed } })
  // The header is a tab group's (tabs-14): a press folds or unfolds it; the second press of a
  // double-click undoes the first's fold and opens the group editor bubble (tabs-13) instead, as
  // does the folder menu's Edit Folder… (the tablet's tap always folds: its menu, on the hold,
  // has the group's name and colour). It is a strip item (lib/tabStrip.ts) – Chrome's group
  // header: Enter, Space, Left and Right fold it, the arrows reach it from the rows (§9.22) – and
  // the strip's tab stop while it stands for the active tab (folded around it). Shift+F10 and
  // the Menu key raise its `contextmenu` on the focused header, so the folder's menu opens
  // there in keyboard mode (`contextMenuAnchor`).
  const key = `folder:${folder.id}`
  const tabIndex = useStripTabIndex(key, containsActive && folder.collapsed)
  const shell = useRef<HTMLDivElement>(null)
  const header = useRef<HTMLDivElement>(null)
  // The desktop's sidebar lists a saved folder's pages under its header while it is unfolded;
  // the tablet's saved row has nothing to fold (its tap opens the group), and neither has the
  // strip's saved chip (§9.37): along the band a saved group is its chip alone – the ring, the
  // name, the count of the pages it keeps as the aside – and a press on it opens the folder.
  const savedPages = !tablet && !horizontal && saved ? (folder.savedTabs ?? []) : []
  // The fold keeps the rows it had – the tabs, or the pages – through the spring, so the block
  // measures whole as it folds (a saved folder's pages are rows of the block as much as tabs).
  const drawn = useGroupFold(
    shell,
    header,
    folder.collapsed,
    { tabs, pages: savedPages },
    horizontal ? 'x' : 'y'
  )
  // The strip's saved chip opens the group, as the tablet's saved row does; the sidebar's saved
  // folder is a disclosure over its pages.
  const opensOnPress = saved && (tablet || horizontal)
  const count = row.count
  const unit = count === 1 ? 'tab' : 'tabs'
  const description =
    tablet || horizontal
      ? `Tab group, ${saved ? 'saved, ' : ''}${count} ${unit}`
      : `${live ? 'Live folder' : 'Folder'}, ${saved ? 'saved, ' : ''}${count} ${unit}`
  // The tablet row's hold (the phone's group card's, `useLongPress`: a haptic tick at 380 ms, the
  // menu on the release, the click after it swallowed): the group's menu as a §9.36 popover at
  // the finger.
  const press = useLongPress(({ x, y }) =>
    run('folder.contextMenu', { folderId: folder.id, x: Math.round(x), y: Math.round(y) })
  )
  const { onContextMenu: holdMenu, ...hold } = press.handlers
  return (
    <div
      ref={shell}
      className={cn(
        'zen-group-fold',
        horizontal
          ? 'zen-strip-group relative flex h-full shrink-0 items-end gap-1'
          : 'flex flex-col gap-0.5'
      )}
      data-group-kind={row.kind}
      data-strip-group-shell={horizontal ? folder.id : undefined}
    >
      <div
        ref={header}
        className={cn(
          'zen-tab',
          compact && !horizontal && 'justify-center px-0',
          tablet && 'zen-group-row',
          horizontal && 'zen-strip-group-chip'
        )}
        role="button"
        aria-label={folder.name}
        aria-description={description}
        aria-expanded={opensOnPress ? undefined : !folder.collapsed}
        data-strip-item={key}
        tabIndex={tabIndex}
        data-active={containsActive && folder.collapsed}
        data-editing={editing || undefined}
        data-drop-into={isDropTarget || undefined}
        data-tab-folder={folder.id}
        data-strip-group={horizontal ? folder.id : undefined}
        data-saved={saved || undefined}
        onFocus={stripFocusIn}
        onBlur={stripFocusOut}
        onKeyDown={stripKeyDown}
        onClick={() => {
          if (tablet) {
            // A hold's release is the menu's, not a tap; the name being edited takes the taps;
            // a saved group's tap brings its pages back.
            if (press.swallowsClick() || renaming) return
            if (saved) run('folder.open', { folderId: folder.id })
            else toggle()
            return
          }
          if (opensOnPress) {
            // The strip's saved chip (§9.37): a press brings the pages back as the group's
            // tabs; there is nothing along the band to fold.
            if (!renaming) run('folder.open', { folderId: folder.id })
            return
          }
          const now = performance.now()
          if (now - lastClick.current < 400) {
            lastClick.current = 0
            run('folder.update', {
              folderId: folder.id,
              patch: { collapsed: collapsedBeforeClick.current }
            })
            openGroupEditor(folder.id)
            return
          }
          lastClick.current = now
          collapsedBeforeClick.current = folder.collapsed
          toggle()
        }}
        onContextMenu={(e) => {
          // The tablet's is the hold's (Chromium raises it during the hold): the menu at the
          // finger, once.
          if (tablet) return holdMenu(e)
          e.preventDefault()
          run('folder.contextMenu', { folderId: folder.id, ...contextMenuAnchor(e) })
        }}
        {...(tablet ? hold : {})}
        data-tooltip={compact ? folder.name : undefined}
      >
        {dragging && <div data-drop={`folder:${folder.id}`} className="absolute inset-0 z-10" />}
        {horizontal ? (
          <>
            {/* The chip's glyph is the shared group glyph (§9.36 / §9.37): the 16 box with the
                10 colour dot, the saved ring, or the folder's own icon – one glyph on every host. */}
            <GroupGlyph folder={folder} saved={saved} />
            {renaming ? (
              <FolderRename folder={folder} />
            ) : (
              <span
                className="min-w-0 truncate text-[13px] font-semibold"
                data-strip-group-name
                data-testid="group-chip-name"
              >
                {folder.name}
              </span>
            )}
            {/* A saved group's members are not along the band, so its chip carries the count
                of the pages it keeps as the row's 13 tabular aside (§9.36); an open group's
                tabs are its own count. */}
            {saved && !renaming && (
              <span
                className="shrink-0 text-[13px] tabular-nums text-[var(--v2-control-text-deemphasized)]"
                data-testid="group-chip-count"
              >
                {count}
              </span>
            )}
            {live && (
              <span
                className={cn(
                  'h-1.5 w-1.5 shrink-0 rounded-full',
                  liveError ? 'bg-[var(--v2-danger)]' : 'zen-live-dot bg-[var(--v2-control-accent)]'
                )}
                data-tooltip={liveError ?? 'Live folder – updates automatically'}
              />
            )}
          </>
        ) : tablet ? (
          <>
            <GroupGlyph folder={folder} saved={saved} />
            {!compact &&
              (renaming ? (
                <FolderRename folder={folder} />
              ) : (
                <>
                  <span className="min-w-0 flex-1 truncate" data-testid="group-row-name">
                    {folder.name}
                  </span>
                  <span className="zen-group-row-count" data-testid="group-row-count">
                    {count}
                  </span>
                  {/* A saved group has nothing to fold: its chevron's box stays, empty, so the
                      counts of saved and open rows share one edge. An open group's chevron is
                      the ONE glyph, turned 90° by the fold's progress (`.zen-group-row-chevron`,
                      `--zen-fold-progress`): › folded, ⌄ open, and every angle between as the
                      rows fold – never a swap at the commit. */}
                  {saved ? (
                    <span className="zen-group-row-chevron" aria-hidden />
                  ) : (
                    <ChevronRight className="zen-group-row-chevron" aria-hidden />
                  )}
                </>
              ))}
          </>
        ) : (
          <>
            {/* The group's mark in the glyph slot – the 10 dot of its colour, the 2 px ring for
                a saved one, the folder's own icon where it has one – the tablet row's and the
                phone card's (Chrome's saved-group mark is the hollow one). */}
            <GroupGlyph folder={folder} saved={saved} />
            {!compact &&
              (renaming ? (
                <FolderRename folder={folder} />
              ) : (
                <>
                  <span className="min-w-0 flex-1 truncate" data-testid="folder-row-name">
                    {folder.name}
                  </span>
                  {live && (
                    <span
                      className={cn(
                        'h-1.5 w-1.5 shrink-0 rounded-full',
                        liveError
                          ? 'bg-[var(--v2-danger)]'
                          : 'zen-live-dot bg-[var(--v2-control-accent)]'
                      )}
                      data-tooltip={liveError ?? 'Live folder – updates automatically'}
                    />
                  )}
                  {/* The count as the tablet row's 13 tabular aside at 69% (§9.36), folded and
                      open alike: the tabs the folder holds, or the pages a saved one keeps. */}
                  <span
                    className="text-[13px] tabular-nums text-[var(--v2-control-text-deemphasized)]"
                    data-testid="group-count"
                  >
                    {count}
                  </span>
                  {/* The disclosure's chevron: one glyph, › folded and ⌄ open, turned through
                      the angles between on the fold's progress – the same value as the block's
                      height (§9.36 as amended, §11.1) – so the folded state reads no earlier
                      than the container rests. The rest angle is the header's state's
                      (`aria-expanded`), the in-flight one the fold's (`--zen-fold-progress`). */}
                  <ChevronRight
                    className={cn(
                      'zen-group-row-chevron',
                      V2_TRAILING_GLYPH,
                      'text-[var(--v2-control-text-deemphasized)]'
                    )}
                  />
                </>
              ))}
          </>
        )}
      </div>
      {/* The folder's rows as their own tablist under the header (a11y-02) – along the strip
          beside it (§9.37) – and the list a row of them is dragged in (lib/drag.ts: a row's list
          is its parent). Folded, there is no list (an empty one would take the block's gap under
          the header). */}
      {drawn.tabs.length > 0 && (
        <div
          className={cn(
            'zen-group-rows flex',
            horizontal ? 'h-full items-end gap-1' : 'flex-col gap-0.5'
          )}
          {...tablistProps(`${folder.name} tabs`, horizontal ? 'horizontal' : 'vertical')}
        >
          <TabSet tabs={drawn.tabs}>
            {stripRows(drawn.tabs, splitGroups).map((row) => (
              <StripRowItem
                key={rowKey(row)}
                row={row}
                activeTabId={activeTabId}
                compact={compact}
                indent={!horizontal}
                parent={key}
                slot={slot}
              />
            ))}
          </TabSet>
        </div>
      )}
      {/* A saved folder's pages, unfolded (the sidebar's disclosure): buttons that open the
          folder, not tabs – so a run of their own under the header, outside any tablist (a
          tablist holds tabs alone); kept drawn while the fold shuts over them. */}
      {drawn.pages.length > 0 && (
        <div className="zen-group-rows flex flex-col gap-0.5" data-saved-pages={folder.id}>
          {drawn.pages.map((page, index) => (
            <SavedPageRow
              key={`${index}:${page.url}`}
              folder={folder}
              page={page}
              index={index}
              count={drawn.pages.length}
              compact={compact}
              parent={key}
            />
          ))}
        </div>
      )}
      {horizontal && (
        <span
          className="zen-strip-group-line"
          data-strip-group-line={folder.id}
          data-group-rgb=""
          style={groupColorVars(folder.color) as CSSProperties}
          aria-hidden
        />
      )}
    </div>
  )
}

/**
 * A page a saved folder keeps (TAB-16's desktop half), listed under the unfolded header as a
 * row of the folder: §5's 32 row, indented as the folder's tabs are, with the page's favicon at
 * 16 and its title in the deemphasised 69% (the sleeping row's fade: a page, not a live tab – no
 * close, no audio, no drag). The live row's trailing slot – the 24 px its close control takes –
 * stays reserved and empty, so the title's edge holds as the folder closes and opens again and
 * a name truncates the same way in both rows. A press, Enter or Space opens the folder, which
 * brings every page back as its tabs (`folder.open`); the row is a strip item in the tab order
 * (`saved:<id>:<n>`, lib/tabStrip.ts) and its context menu is the folder's.
 */
function SavedPageRow({
  folder,
  page,
  index,
  count,
  compact,
  parent
}: {
  folder: Folder
  page: SavedGroupTab
  index: number
  count: number
  compact: boolean
  parent: string
}): JSX.Element {
  const key = `saved:${folder.id}:${index}`
  const tabIndex = useStripTabIndex(key, false)
  const title = page.title.trim() || getHost(page.url) || page.url
  const source: FaviconSource = {
    url: page.url,
    title,
    favicon: page.favicon ?? null,
    customIcon: null,
    customTitle: null,
    loading: false,
    discarded: false,
    containerId: DEFAULT_CONTAINER_ID
  }
  return (
    <div
      className={cn('zen-tab zen-saved-page', compact && 'justify-center px-0', 'ml-5')}
      role="button"
      aria-label={title}
      aria-description={`Saved page ${index + 1} of ${count}, opens the folder`}
      data-saved-page={index}
      data-indent
      data-strip-item={key}
      data-strip-parent={parent}
      tabIndex={tabIndex}
      data-tooltip={compact ? title : undefined}
      onFocus={stripFocusIn}
      onBlur={stripFocusOut}
      onKeyDown={stripKeyDown}
      onClick={() => run('folder.open', { folderId: folder.id })}
      onContextMenu={(e) => {
        e.preventDefault()
        run('folder.contextMenu', { folderId: folder.id, ...contextMenuAnchor(e) })
      }}
    >
      <Favicon tab={source} />
      {!compact && (
        <>
          <span className="zen-tab-title min-w-0 flex-1" data-testid="saved-page-title">
            {title}
          </span>
          <span className="h-6 w-6 shrink-0" data-testid="saved-page-slot" aria-hidden />
        </>
      )}
    </div>
  )
}

/**
 * A blur the host caused, not the user: the chrome document itself lost the focus (the host moved
 * the Android focus to the page's view, a desktop click landed in a page view or another window),
 * so the focus went to no control of the chrome's. Blink dispatches it with no `relatedTarget` and
 * `document.hasFocus()` already false; a blur onto another chrome control names the control, and
 * a tap on the chrome's own background leaves the document focused.
 */
function hostCausedBlur(e: ReactFocusEvent): boolean {
  return e.relatedTarget === null && !document.hasFocus()
}

/**
 * The group's inline rename. The field stays until Enter (commit), Escape (cancel) or the focus
 * moving to another chrome control: a blur the host caused (`hostCausedBlur`) does not commit it –
 * the tablet's rename pick used to lose the field to the host's focus move landing on the page a
 * frame after the mount (nightly `tablet-groups` §6); the pick no longer asks for that move
 * (`pickMenuItem`, `keepsKeyboard`), and should the focus leave the document all the same, the
 * field keeps its text and takes the keyboard back when the chrome is focused again.
 */
function FolderRename({ folder }: { folder: Folder }): JSX.Element {
  const [value, setValue] = useState(folder.name)
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => {
    ref.current?.focus()
    ref.current?.select()
  }, [])
  const commit = (save: boolean): void => {
    uiStore.set({ renamingFolderId: null })
    if (save && value.trim())
      run('folder.update', { folderId: folder.id, patch: { name: value.trim() } })
  }
  return (
    <input
      ref={ref}
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onBlur={(e) => {
        if (!hostCausedBlur(e)) commit(true)
      }}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commit(true)
        if (e.key === 'Escape') commit(false)
        e.stopPropagation()
      }}
      className="min-w-0 flex-1 rounded-md bg-[var(--v2-control-fill)] px-1.5 py-0.5 outline-none ring-1 ring-[var(--v2-control-accent)]"
    />
  )
}
