import { screen } from 'electron'
import type { MenuItemTemplate, MenuPopupOptions, MenuRole } from '../../core/platform'
import type { Point } from '../../shared/types'

/**
 * Where a native menu opens, in Electron's `Menu.popup` terms – `x`,`y` in DIP relative to the
 * window's content bounds, which at zoom 1 are the chrome document's CSS pixels: no scale
 * conversion (shortcuts-menus-167, §9.23).
 *
 * A menu that belongs to an element – the focused sidebar tab under Shift+F10, the omnibox
 * under the Menu key, a "⋯" button pressed with Enter – hangs from that element's bottom-left
 * corner, as a menu bar's menus hang from their titles, so it never covers what it is about and
 * the eye finds it under the thing it acts on. Chromium's `MenuController` does the flipping:
 * above the point when the screen runs out below, to the left when it runs out on the right.
 * The core's point (`x`,`y`) stands when it names no element; neither, and the menu opens at
 * the pointer, which Electron does by itself when `popup` gets no position.
 *
 * `content` is the window's content size: an element scrolled or clipped out of the window
 * (a sidebar row under the strip's shadow, a bookmark under the bar's overflow) anchors the
 * menu at the nearest edge of the window rather than off it, where Chromium would clamp it to
 * the screen and lose the link to the element altogether.
 */
export function popupPoint(
  anchor: Pick<MenuPopupOptions, 'x' | 'y' | 'rect'>,
  content?: { width: number; height: number }
): Point | undefined {
  const point = anchor.rect
    ? { x: anchor.rect.x, y: anchor.rect.y + anchor.rect.height }
    : anchor.x !== undefined && anchor.y !== undefined
      ? { x: anchor.x, y: anchor.y }
      : undefined
  if (!point) return undefined
  const clamp = (v: number, max: number | undefined): number =>
    max === undefined ? v : Math.min(Math.max(v, 0), Math.max(0, max))
  return {
    x: Math.round(clamp(point.x, content?.width)),
    y: Math.round(clamp(point.y, content?.height))
  }
}

/**
 * Where the pointer is, in the window's content coordinates (the chrome document's CSS pixels at
 * zoom 1): a context menu with no anchor of its own opens there. Undefined when the pointer is
 * outside the window, or the system cannot say where it is (some Wayland sessions): the renderer
 * then uses the last point the chrome saw.
 */
export function pointerInWindow(content: {
  x: number
  y: number
  width: number
  height: number
}): Point | undefined {
  let cursor: Point
  try {
    cursor = screen.getCursorScreenPoint()
  } catch {
    return undefined
  }
  const x = cursor.x - content.x
  const y = cursor.y - content.y
  if (x < 0 || y < 0 || x > content.width || y > content.height) return undefined
  return { x: Math.round(x), y: Math.round(y) }
}

/** The editing commands a webContents runs itself, by the menu role that names them. */
interface EditCommand {
  run: (wc: Electron.WebContents) => void
  key: string | null
  shift: boolean
}

const EDIT_ROLES: Partial<Record<MenuRole, EditCommand>> = {
  undo: { run: (wc: Electron.WebContents) => wc.undo(), key: 'z', shift: false },
  redo: { run: (wc: Electron.WebContents) => wc.redo(), key: 'z', shift: true },
  cut: { run: (wc: Electron.WebContents) => wc.cut(), key: 'x', shift: false },
  copy: { run: (wc: Electron.WebContents) => wc.copy(), key: 'c', shift: false },
  paste: { run: (wc: Electron.WebContents) => wc.paste(), key: 'v', shift: false },
  pasteAndMatchStyle: {
    run: (wc: Electron.WebContents) => wc.pasteAndMatchStyle(),
    key: 'v',
    shift: true
  },
  delete: { run: (wc: Electron.WebContents) => wc.delete(), key: null, shift: false },
  selectAll: { run: (wc: Electron.WebContents) => wc.selectAll(), key: 'a', shift: false }
}

/** The chord an edit row shows: `Ctrl+C`, `Ctrl+Shift+V`; `⌘C`, `⇧⌘V` on macOS. */
function editHint(key: string, shift: boolean, platform: NodeJS.Platform): string {
  const k = key.toUpperCase()
  if (platform === 'darwin') return `${shift ? '⇧' : ''}⌘${k}`
  return `Ctrl+${shift ? 'Shift+' : ''}${k}`
}

/**
 * A menu template the chrome can draw: every edit role (Cut, Copy, Paste…) becomes a click that
 * runs the command on `target` – the document that had the keyboard when the menu was asked for –
 * with its usual chord shown at the row's end. Roles the chrome cannot draw (none appear in a
 * context menu today) are left out rather than shown dead. `keepsKeyboard`: the target is the
 * chrome's own document (the address bar's field), so the field gets the keyboard back before the
 * command runs instead of the page taking it.
 */
export function withEditRoles(
  items: MenuItemTemplate[],
  target: Electron.WebContents | null,
  keepsKeyboard: boolean,
  platform: NodeJS.Platform
): MenuItemTemplate[] {
  const out: MenuItemTemplate[] = []
  for (const item of items) {
    if (item.submenu) {
      out.push({
        ...item,
        submenu: withEditRoles(item.submenu, target, keepsKeyboard, platform)
      })
      continue
    }
    if (!item.role) {
      out.push(item)
      continue
    }
    const edit = EDIT_ROLES[item.role]
    if (!edit) continue
    const rest: MenuItemTemplate = { ...item }
    delete rest.role
    out.push({
      ...rest,
      ...(edit.key && !item.hint ? { hint: editHint(edit.key, edit.shift, platform) } : {}),
      ...(keepsKeyboard ? { keepsKeyboard: true } : {}),
      click: () => {
        if (target && !target.isDestroyed()) edit.run(target)
      }
    })
  }
  return out
}
