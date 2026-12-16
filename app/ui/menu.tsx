/**
 * Menus: the popup surface, a row and a separator, shared by every `Menu`, `ContextMenu` and `Submenu` in the app.
 * App code passes `menuPopup()` as `popupStyle` and fills it with `MenuRow` / `MenuSep`; it does not restyle them.
 */
import type { JSX, ViewStyle } from "nsh";
import { platform, Text, View } from "nsh";
import { MenuItem, MenuSeparator } from "nsh/base";
import { Icon, type IconName } from "./icons";
import type { PopupSide } from "./popup";
import { alpha, colors } from "./theme";
import { corner, duration, fill, font, leading, menuGlass, space, touch } from "./tokens";

/** iOS menus float as Liquid Glass with the system's rounder corners; other platforms keep the solid popup. */
const ios = platform.os === "ios";

/**
 * The popup of a menu: on iOS the glass surface (`menuGlass`), elsewhere the surface, one hairline, a soft shadow. On
 * Windows a popup's layer does not see the window under it, so a blur there has nothing to blur: the surface stays
 * all but opaque (the blur is kept for when the runtime draws it).
 */
export const menuPopup = (): ViewStyle => ios
  ? { minWidth: 200, padding: space.sm, ...menuGlass(colors.surface, corner.sheet) }
  : {
      minWidth: 160,
      padding: space.xs,
      borderRadius: corner.popup,
      borderCurve: "continuous",
      borderWidth: 1,
      borderColor: colors.line,
      ...(platform.os === "windows" ? { backgroundColor: alpha(colors.surface, 0.96), backdropFilter: "blur(20px)" } : { backgroundColor: colors.surface }),
      boxShadow: "0 4px 14px rgba(0,0,0,0.08), 0 1px 3px rgba(0,0,0,0.05)",
    };

/** A row's corner inside the popup: concentric with the popup's corner across its padding. */
export const menuRowCorner = ios ? corner.sheet - space.sm : corner.popup - space.xs;

/**
 * The popup box a `Menu` / `ContextMenu` gets (`popupStyle`, which its submenus take too): it carries the surface and
 * its shadow itself, since the menu scrolls its contents in a clipping view and a shadow drawn inside would be cut at
 * the box's edges. It comes in with `menuEnter` as `popupStartingStyle`.
 */
export const menuBox = (look: ViewStyle = menuPopup()): ViewStyle => ({
  ...look,
  transitionProperty: "opacity, transform",
  transitionDuration: 150,
  transitionTimingFunction: "ease-out",
});

/** The first frame of a menu's box (`popupStartingStyle`): `popIn`'s fade, grow and slide out of the trigger. */
export const menuEnter = (side: PopupSide = "bottom"): ViewStyle => {
  const away = side === "top" || side === "left" ? 4 : -4;
  const slide = side === "top" || side === "bottom" ? { translateY: away } : { translateX: away };
  return { opacity: 0, transform: [{ scale: 0.96 }, slide] };
};

/** A menu's contents; the surface is the popup box's (`menuBox`). */
export function MenuPanel(props: { style?: ViewStyle; children: JSX.Element }) {
  return <View style={props.style}>{props.children}</View>;
}

/**
 * How strong a highlight is on Windows' see-through surfaces (the window over its Acrylic, the menus): lighter, so a
 * row's fill does not read as a grey slab over what shows through.
 */
export const seeThroughFill = platform.os === "windows" ? 0.6 : 1;

/** A row's hover and press: the ghost control's fills. */
export const menuRowHover = (): ViewStyle => ({ backgroundColor: alpha(colors.text, fill.ghostHover * seeThroughFill) });
const menuRowPress = (): ViewStyle => ({ backgroundColor: alpha(colors.text, fill.ghostPress * seeThroughFill) });

/**
 * A menu row's measures, the one set every menu takes (`MenuRow`, `MenuLabel`, and a custom row that cannot be a
 * `MenuRow`): its height, padding and gap, the leading icon's size, the label's and the detail's type.
 */
export const menuRow = {
  height: touch ? 44 : 30,
  padX: space.md,
  gap: space.md,
  icon: touch ? 18 : 15,
  label: { fontSize: font.sm, lineHeight: leading.sm },
  detail: { fontSize: font.xs, lineHeight: leading.xs },
} as const;

/**
 * A menu row, the only one menus use: an optional leading icon (or `lead`, a mark of the caller's), a label with an
 * optional `detail` line under it, then `right` (a shortcut, a value) and, for a choice, a trailing check while
 * `checked`. `danger` for a destructive row; `children` for a custom row in the same frame.
 */
export function MenuRow(props: {
  label?: string;
  detail?: string;
  icon?: IconName;
  lead?: JSX.Element;
  right?: JSX.Element;
  /** A choice: the row is a radio item, checked or not, and shows a trailing check while checked. */
  checked?: boolean;
  danger?: boolean;
  disabled?: boolean;
  closeOnSelect?: boolean;
  onSelect: () => void;
  testID?: string;
  children?: JSX.Element;
}) {
  const fg = () => (props.danger ? colors.danger : colors.text);
  const choice = () => props.checked !== undefined;
  return (
    <MenuItem
      testID={props.testID}
      role={choice() ? "menuitemradio" : undefined}
      checked={props.checked}
      closeOnSelect={props.closeOnSelect}
      disabled={props.disabled}
      onSelect={props.onSelect}
      hoverStyle={menuRowHover()}
      activeStyle={menuRowPress()}
      disabledStyle={{ opacity: 0.45 }}
      style={{
        minHeight: menuRow.height,
        flexDirection: "row",
        // a row with a detail line keeps its icon and check beside the label's first line
        alignItems: props.detail ? "flex-start" : "center",
        gap: menuRow.gap,
        paddingHorizontal: menuRow.padX,
        paddingVertical: props.detail ? space.sm : 0,
        borderRadius: menuRowCorner,
        borderCurve: "continuous",
        transitionProperty: "background-color",
        transitionDuration: duration.quick,
      }}
    >
      {props.lead ? <View style={{ width: menuRow.icon, height: leading.sm, alignItems: "center", justifyContent: "center" }}>{props.lead}</View>
        : props.icon ? <View style={{ height: leading.sm, justifyContent: "center" }}><Icon name={props.icon} size={menuRow.icon} tint={props.danger ? colors.danger : colors.muted} /></View>
        : null}
      {props.label ? (
        <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
          <Text style={{ ...menuRow.label, numberOfLines: 1, color: fg() }}>{props.label}</Text>
          {props.detail ? <Text style={{ ...menuRow.detail, color: colors.muted }}>{props.detail}</Text> : null}
        </View>
      ) : null}
      {props.children}
      {props.right}
      {choice() ? (
        <View style={{ width: 14, height: leading.sm, alignItems: "center", justifyContent: "center" }}>
          {props.checked ? <Icon name="check" size={14} tint={colors.text} /> : null}
        </View>
      ) : null}
    </MenuItem>
  );
}

/** A group's title inside a menu: quiet, on the rows' inset. */
export function MenuLabel(props: { label: string }) {
  return (
    <Text style={{ ...menuRow.detail, fontWeight: "500", color: colors.faint, paddingHorizontal: menuRow.padX, paddingTop: space.xs, paddingBottom: 2 }}>
      {props.label}
    </Text>
  );
}

/** The line between groups of a menu. */
export function MenuSep() {
  return <MenuSeparator style={{ height: 1, marginVertical: space.xs, marginHorizontal: space.md, backgroundColor: alpha(colors.text, 0.14) }} />;
}
