import type { ViewStyle } from "nsh";
import { Text, View } from "nsh";
import { Tooltip as BaseTooltip } from "nsh/base";
import type { PopupSide } from "./popup";
import { alpha, colors } from "./theme";
import { corner, font, leading, space } from "./tokens";

/** The bubble: the popup surface (the theme's `popover`, one hairline, a soft shadow) at the badge's tighter radius. */
const bubble = (): ViewStyle => ({
  flexDirection: "row",
  alignItems: "center",
  gap: space.md,
  paddingHorizontal: space.md,
  paddingVertical: space.xs,
  borderRadius: corner.icon,
  borderCurve: "continuous",
  borderWidth: 0.5,
  borderColor: alpha(colors.text, 0.12),
  backgroundColor: colors.popover,
  boxShadow: "0 4px 12px rgba(0,0,0,0.12)",
});

const origins: Record<PopupSide, string> = { bottom: "top", top: "bottom", left: "right", right: "left" };

const startLook = (side: PopupSide): ViewStyle => {
  const away = side === "top" || side === "left" ? 3 : -3;
  const shift = side === "top" || side === "bottom" ? { translateY: away } : { translateX: away };
  return { opacity: 0, transform: [{ scale: 0.96 }, shift] };
};

/** What a tooltip shows: its text, then the keys of a `shortcut`, faint. Also the static sample of the preview. */
export function TooltipContent(props: { label: string; shortcut?: string; style?: ViewStyle }) {
  return (
    <View style={[bubble(), props.style ?? null]}>
      <Text style={{ fontSize: font.badge, lineHeight: leading.badge, color: colors.popoverText }}>{props.label}</Text>
      <If when={props.shortcut}>
        <Text style={{ fontSize: font.badge, lineHeight: leading.badge, color: colors.faint, fontVariant: ["tabular-nums"] }}>{props.shortcut}</Text>
      </If>
    </View>
  );
}

/**
 * A short text as an element's `tooltip`: styles `nsh/base`'s `Tooltip` directly with `startingStyle` so the first
 * hover fades in smoothly while moving between sibling toolbar buttons within NSH's 300 ms grace period skips the
 * entrance and switches instantaneously (`HintReason::Instant`).
 */
export function Tooltip(props: { label: string; shortcut?: string; placement?: PopupSide; delay?: number }) {
  const side = () => props.placement ?? "top";
  return (
    <BaseTooltip
      placement={props.placement}
      delay={props.delay}
      style={{
        ...bubble(),
        transformOrigin: origins[side()],
        transitionProperty: "opacity, transform",
        transitionDuration: 150,
        transitionTimingFunction: "ease-out",
      }}
      startingStyle={startLook(side())}
    >
      <Text style={{ fontSize: font.badge, lineHeight: leading.badge, color: colors.popoverText }}>{props.label}</Text>
      <If when={props.shortcut}>
        <Text style={{ fontSize: font.badge, lineHeight: leading.badge, color: colors.faint, fontVariant: ["tabular-nums"] }}>{props.shortcut}</Text>
      </If>
    </BaseTooltip>
  );
}
