/**
 * Menus: Nex / macOS-native Liquid Glass popup surface, compact 26pt rows, and inset separators.
 * Shared by every `Menu`, `ContextMenu`, and `Submenu` in the app.
 */
import type { JSX, ViewStyle } from "nsh";
import { platform, Text, View } from "nsh";
import { MenuItem, MenuSeparator } from "nsh/base";
import { isLiquidMac, noBackdropBlur } from "./glass";
import { Icon, type IconName } from "./icons";
import type { PopupSide } from "./popup";
import { alpha, colors, isDark } from "./theme";
import { corner, duration, fill, font, leading, menuGlass, space, touch } from "./tokens";

/** iOS menus float as Liquid Glass with the system's rounder corners; macOS uses frosted Liquid Glass. */
const ios = platform.os === "ios";

/**
 * The popup of a menu:
 * - iOS 26+: bare native Liquid Glass (`menuGlass`).
 * - macOS 26+: Nex-style frosted Liquid Glass (`glassEffect: "regular"` + calibrated wash + crisp specular rim).
 * - Windows / Linux / earlier OSes: crisp opaque/frosted fallback with refined contact shadow.
 */
export const menuPopup = (): ViewStyle => {
  if (ios) return { minWidth: 196, padding: space.sm, ...menuGlass(colors.surface, corner.sheet) };
  const dark = isDark();
  if (isLiquidMac) {
    return {
      minWidth: 148,
      padding: 5,
      borderRadius: 14,
      borderCurve: "continuous",
      borderWidth: 0,
      backgroundColor: "transparent",
      boxShadow: "none",
      glassEffect: "regular",
      glassTintColor: dark ? "rgba(24, 28, 36, 0.42)" : "rgba(255, 255, 255, 0.34)",
      backdropFilter: "blur(24px) saturate(1.6)",
    };
  }
  return {
    minWidth: 148,
    padding: 4,
    borderRadius: 10,
    borderCurve: "continuous",
    borderWidth: 0.5,
    borderColor: colors.border,
    ...(platform.os === "windows"
      ? { backgroundColor: alpha(colors.popover, 0.96), backdropFilter: "blur(20px)" }
      : noBackdropBlur
        ? { backgroundColor: colors.popover }
        : { backgroundColor: alpha(colors.popover, 0.94), backdropFilter: "blur(24px) saturate(1.5)" }),
    boxShadow: dark
      ? "0 0 1px rgba(0,0,0,0.4), 0 10px 28px rgba(0,0,0,0.42)"
      : "0 0 1px rgba(0,0,0,0.14), 0 8px 24px rgba(15,23,42,0.12)",
  };
};

/** A row's corner inside the popup: concentric with the popup's corner across its padding. */
export const menuRowCorner = ios ? corner.sheet - space.sm : isLiquidMac ? 9 : 6;

/**
 * The popup box a `Menu` / `ContextMenu` gets (`popupStyle`, which its submenus take too).
 */
export const menuBox = (look: ViewStyle = menuPopup()): ViewStyle => ({
  ...look,
  transitionProperty: "opacity, transform",
  transitionDuration: 140,
  transitionTimingFunction: "ease-out",
});

/** The first frame of a menu's box (`popupStartingStyle`): crisp fade + gentle scale & slide. */
export const menuEnter = (side: PopupSide = "bottom"): ViewStyle => {
  const away = side === "top" || side === "left" ? 4 : -4;
  const slide = side === "top" || side === "bottom" ? { translateY: away } : { translateX: away };
  return { opacity: 0, transform: [{ scale: 0.96 }, slide] };
};

/** A menu's contents; the surface is the popup box's (`menuBox`). */
export function MenuPanel(props: { style?: ViewStyle; children: JSX.Element }) {
  return <View style={props.style}>{props.children}</View>;
}

/** Lighter highlight on Windows Acrylic so hovered rows stay translucent. */
export const seeThroughFill = platform.os === "windows" ? 0.6 : 1;

/** A row's hover and press fills. */
export const menuRowHover = (): ViewStyle => ({ backgroundColor: alpha(colors.text, fill.ghostHover * seeThroughFill) });
const menuRowPress = (): ViewStyle => ({ backgroundColor: alpha(colors.text, fill.ghostPress * seeThroughFill) });

/**
 * Compact Nex / macOS menu row metrics (26pt single-line rows on desktop, 44pt on touch).
 */
export const menuRow = {
  height: touch ? 44 : 26,
  padX: touch ? 12 : 9,
  gap: touch ? 10 : 8,
  icon: touch ? 18 : 14,
  label: { fontSize: touch ? font.sm : 13, lineHeight: touch ? leading.sm : 17 },
  detail: { fontSize: touch ? font.xs : 11.5, lineHeight: touch ? leading.xs : 15 },
} as const;

/**
 * A menu row: optional leading icon/mark, crisp 13pt label (+ optional 11.5pt detail), trailing slot or radio check.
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
        alignItems: props.detail ? "flex-start" : "center",
        gap: menuRow.gap,
        paddingHorizontal: menuRow.padX,
        paddingVertical: props.detail ? 6 : 0,
        borderRadius: menuRowCorner,
        borderCurve: "continuous",
        cursor: "default",
        transitionProperty: "background-color",
        transitionDuration: duration.quick,
      }}
    >
      {props.lead ? <View style={{ width: menuRow.icon, height: menuRow.label.lineHeight, alignItems: "center", justifyContent: "center" }}>{props.lead}</View>
        : props.icon ? <View style={{ height: menuRow.label.lineHeight, justifyContent: "center" }}><Icon name={props.icon} size={menuRow.icon} tint={props.danger ? colors.danger : colors.muted} /></View>
        : null}
      {props.label ? (
        <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
          <Text style={{ ...menuRow.label, fontWeight: props.checked ? "500" : "400", numberOfLines: 1, color: fg() }}>{props.label}</Text>
          {props.detail ? <Text style={{ ...menuRow.detail, color: colors.muted }}>{props.detail}</Text> : null}
        </View>
      ) : null}
      {props.children}
      {props.right}
      {choice() ? (
        <View style={{ width: 14, height: menuRow.label.lineHeight, alignItems: "center", justifyContent: "center" }}>
          {props.checked ? <Icon name="check" size={13} weight={2.2} tint={colors.info} /> : null}
        </View>
      ) : null}
    </MenuItem>
  );
}

/** A group's title inside a menu: quiet, on the rows' inset. */
export function MenuLabel(props: { label: string }) {
  return (
    <Text style={{ ...menuRow.detail, fontWeight: "600", color: colors.faint, paddingHorizontal: menuRow.padX, paddingTop: 4, paddingBottom: 2 }}>
      {props.label}
    </Text>
  );
}

/** The line between groups of a menu. */
export function MenuSep() {
  return <MenuSeparator style={{ height: 0.5, marginVertical: 4, marginHorizontal: menuRow.padX, backgroundColor: alpha(colors.text, 0.12) }} />;
}
