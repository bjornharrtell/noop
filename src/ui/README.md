# src/ui — Noop's component layer

`src/ui` is the only place where Noop's controls get their look. App code (`App.tsx` and the other folders of `src/`) composes
these components and passes data and behavior; it does not restyle them with inline colors, radii or paddings.

The window's materials, transparency, fades and other cross-cutting look rules are in [`docs/DESIGN.md`](../../docs/DESIGN.md).

## Rules

- New UI uses a `ui` component. If none fits, add or extend one here first, then use it.
- No parallel copies: a control defined in `App.tsx` that duplicates one here is a bug.
- Sizes, radii, spacing, type and the glass surface come from `tokens.ts`; colors from `theme.ts` (`theme.json`).
- Radius ladder, largest first: composer (24) > settings card (14) > menu popup (10) > row (8) > field (7) > button (6)
  > icon button (5) > badge (4) > key (3). Controls stay tight; only the surfaces they sit on are soft.
  A small button never gets a pill; only the composer's send is round.
- One set of states everywhere: hover and press are the text color's `fill` steps (`tokens.ts`), keyboard focus on a button,
  switch or chip is `focusRing`, a text field's focus only strengthens its edge (`fieldFocus`, no ring), disabled is
  half strength with no hover or press.
- API follows gpui-component: an enum `variant` and `size`, positive flags (`loading`, `selected`, `checked`,
  `tooltip`), never negative switches like `hideX` / `noX`.
- Look follows ReUI / shadcn: flat fills, no decorative borders, no left-border accents. Icons are Lucide (`icons.tsx`).
- Status colors: running blue, waiting yellow, online / done green, error red (`Indicator`, `statusColor`).

## Components

| Component | Use |
|---|---|
| `Button` | Labelled action. `variant`: primary / secondary / outline / ghost / danger; `size`: sm / md; `icon`, `loading`, `checked`, `kbd`, `note`, `grow`. |
| `IconButton` | Icon-only action. Square `ghost` (toolbars, sidebar) in `size` sm / md, or round `primary` (send). `label` is its name and tooltip. |
| `Input` | One-line text field, as tall as a `md` button. |
| `Switch` | On / off. |
| `Segmented` | One of a few short options, all in view (the appearance). `fill` spans the row; `glass` on a glass sheet. |
| `Badge` | Short tag. `variant`: neutral / accent / info / warn / danger. |
| `Count` | A number that asks to be seen (unread). `variant`: accent / neutral. |
| `Indicator` | Status dot. `status`: running / waiting / done / online / queued / idle / error. |
| `Kbd` | A key or shortcut. |
| `Separator` | Hairline; `top` lays it on a row's top edge, `vertical` for columns. |
| `Tooltip` | Hover bubble with an optional shortcut, for an element's `tooltip`; `TooltipContent` is its bubble. |

## Preview

`nsh run src/ui/preview.tsx` opens every component in each variant; use it for review and before / after screenshots.

## License

The theme, icons and helpers were first vendored from NSH (examples/nsh-gallery-ui, https://github.com/longbridge/nsh)
under the Apache License 2.0 — see LICENSE.
