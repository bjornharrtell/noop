# Noop design rules

How Noop's desktop client looks and why. `src/ui/README.md` covers the component layer (which control to use, the
radius ladder, states); this file covers the window, its materials and transparency, and the details that keep them
legible. When a change here and the code disagree, fix one of them in the same change.

## The window

- The window's background is the system's material behind it, set in `nsh.json` (`window.backdrop`) so Windows has it
  when the window is made (a backdrop set later does not make the window see-through there). At startup the app picks
  the platform's material: macOS `sidebar`, Windows `popover` (Acrylic). Windows' Mica only tints the window with the
  wallpaper and never shows what is behind it, so it does not give the see-through look.
- `windowMaterial` in `App.tsx` is true on the desktops that have one (macOS, Windows). Linux has none: everything
  there stays opaque.
- No opaque fill may sit between the material and the content. On Windows the app root is transparent once signed in,
  and the pages that show the material (`seeThrough`: the channel, and the team settings on Windows) turn off
  `NavPage`'s `contentBackground`, whose default fill is the window's color.
- Opacity is decided by layers, and layers multiply. The window's tint (`colors.sidebar`) is the one strong layer;
  the chat pane over it adds only a thin layer of `colors.background`, so the sidebar and the pane read as equally
  see-through. Changing how transparent the window looks means changing the window's tint, not each surface.

  | Layer (Windows) | Fill |
  |---|---|
  | Window tint, under the sidebar and the pane | `colors.sidebar` at 0.93 |
  | Chat pane, over the tint | `colors.background` at 0.25 dark / 0.3 light |
  | Pane rim | `colors.text` at 0.12 dark / 0.08 light: kept firm so the pane's edge stays clear |

  macOS draws Liquid Glass instead (clear glass for the pane) and keeps its own values.

## Transparency is always frosted

- Floating pills, notices over the timeline (`↓ N 条新消息`, `回到底部`, `已发送`) and the composer use **X-grade clear Liquid Glass** (`clearGlassPill` / `clearComposerGlass` in `src/ui/glass.ts`): on iOS 26+ and macOS 26+, `glassEffect: "clear interactive"` (pills) or `"clear"` (composer) with `backgroundColor: "transparent"`, `borderWidth: 0`, `boxShadow: "none"`, `borderCurve: "circular"`, and a calibrated `glassTintColor` — never an opaque fill over `"regular"`, which turns glass milky grey.
- On earlier macOS/iOS, Web and Android 12+, floating surfaces fall back to `backdropFilter: "blur(24px) saturate(1.6)"` with a crisp specular rim. Only Linux and Android before 12 draw none, and there these surfaces stay opaque.
- Desktop floating panes (`paneGlass`) use directional top/bottom specular light catch (`paneGlassEdge`) and adjacent split columns use a two-line bevel (`sidebarBevel`). Selected sidebar and list rows use `selectedGlass()` (`regular interactive` on macOS 26+, specular-lit layered pill elsewhere).
- A popup's layer (menus, the account menu) does not see the window under it on Windows, so a blur there has nothing
  to blur. Popups stay all but opaque (0.96) on Windows; the blur is kept for when the runtime draws it.
- Surfaces that lie directly on the system material (the window tint, the chat pane) need no blur of their own: the
  material is already blurred.

## Edges and fades

- A scroll's edge that no hairline separates from what is beside it fades out (`maskImage`) instead of cutting its
  content off: `fadeTop` / `fadeBottom` in `App.tsx`, always `EDGE_FADE` (12 pt). One short length everywhere: a long
  fade is a blurred band, and a screen should have few of them.
- Content clears its own fade: pad the scroll's content by the fade's length, so the first and last rows read in full
  at rest.
- A fade runs straight into the element after it, with no gap: the sidebar's account row sits right under the list's
  fade.
- An edge with a hairline (a page header's bottom border, a dialog header with a border) needs no fade.
- A view takes one mask. A scroll that fades at both ends takes the top fade on a view around it and the bottom fade
  on itself.

## Highlights on see-through surfaces

- Hover, press and selected fills are the text color at the `fill` steps (`tokens.ts`). On Windows' see-through
  surfaces they are scaled by `seeThroughFill` (0.6), so a selected row does not read as a grey slab over the material.
- A trigger stays highlighted while its menu is open (the sidebar rows, the account bar), so it reads as the one the
  menu belongs to.

## Controls

- One size for every control at `md` on the desktops: 32 pt high (`size.control` / `size.field`) with 14 pt text
  (`controlFont`). A field, a number input, a search field, a button, a dropdown and a filter button line up in a row
  and read as one set. Phones keep fields at 16 pt, under which iOS zooms a focused field.
- Corners stay tight (`corner` in `tokens.ts`): field 7, button 6, icon button 5, badge 4, key 3. Only the surfaces
  controls sit on are soft: menu popup 10, settings card 14, dialog 16, composer 24.
- Controls are flat: no drop shadow under a button, a dropdown or a field (on a see-through surface a drop reads as a
  smudge). Shadows belong to surfaces that float: menus, popovers, dialogs.
- A trigger that opens a choice (`Dropdown`) looks like a secondary `Button`: the field's fill, a 1 pt edge at
  `edge.rest`, a firmer edge under the pointer.
- A picked option (`Button` `checked`) takes a light tint of its check's blue and a blue edge, never a grey wash,
  which reads as pressed or disabled.
- A text field's focus strengthens its edge (`fieldFocus`) and draws no ring. Buttons, switches and chips keep the
  keyboard focus ring (`focusRing`): they have no caret to show where the focus is.

## Menus

- Every menu row is a `MenuRow` (`src/ui/menu.tsx`), never a hand-made `MenuItem` with its own padding, type or
  check: one height (30 pt, 44 on phones), one inset and gap (8), a 15 pt leading icon or mark (`lead`), 14 pt label,
  12 pt `detail` under it, `right` for a shortcut or a value, and a choice's check on the trailing side (`checked`).
- A group inside a menu takes a `MenuLabel` title and is parted from the next by a `MenuSep`.
- A custom menu that cannot use `MenuRow` (the account menu's segments) takes its measures from `menuRow`.
- A menu never lays out the choices of a submenu in itself: the row shows the current value and a chevron, and the choices
  open from it (the account menu's language). Appearance is the exception, as it is one short control: segments.
- On iOS the account menu is the system's glass sheet. What lies on it is a wash of the text color (`Section` and
  `Segmented` with `glass`), never an opaque card, so the sheet reads as one piece of glass. A row with nothing to do
  (Mark all as read) and a masked value are left out rather than shown dimmed.

## Sidebar header

- The mark is the app icon's shaded ribbon (the infinity loop) without its dark tile: `assets/logo/logo-dark.png` and
  `assets/logo/logo-light.png` (with `@2x` / `@3x`), cut from `assets/icon/icon-desktop.png`. Never redraw it as a flat outline.
- Dark appearance: the icon's own cream and teal. Light appearance: the cream band turns to ink with its shading kept,
  the teal stays, so it holds up on a light background.
- 18 pt next to the 14 pt name. It is centred on the rows' icon column, and the name starts where the rows' labels do.
  Check alignment on a screenshot: measure the edges rather than judging by eye.

## Composer

- On desktops the field's text is 15 pt (17 pt on phones), a step under the messages, so the field reads as a field.
- Its line is 22 pt in the 36 pt compact pill. On Windows it is padded 5.5 pt above and 8.5 pt below, so the text's ink
  centres on the round buttons (`+`, the microphone); other desktops pad it evenly. When the size or the font changes,
  re-measure the text against the buttons on each platform.

## Appearance

- Appearance is Auto, Light or Dark everywhere it is offered (the account menu, settings, the app menu). Auto follows
  the system as it switches and stores nothing; the selected segment is the user's choice, not the current scheme.

## Checking a change

- Look at it on the platform it is for, in both appearances, with the window active (Windows draws Mica and Acrylic
  solid in an inactive window) and over a busy wallpaper.
- Sample pixels from a screenshot when something looks off: a neutral grey where a tint should show means an opaque
  layer is still in the way.
