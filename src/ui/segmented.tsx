import { platform, Text } from "nsh";
import { Tab, Tabs } from "nsh/base";
import { selectedGlass } from "./glass";
import { alpha, colors, isDark } from "./theme";
import { duration, fill } from "./tokens";

/**
 * Nex-exact Liquid Glass Segmented TabBar built on `nsh/base` `Tabs` + `Tab`.
 *
 * - Native spring-animated thumb (`Tabs` `indicatorStyle` moves between tabs via native `spring_move` at 120fps,
 *   respecting reduced motion automatically).
 * - Exact concentric pixel math (border-box):
 *   - Outer track: height 30pt, border 1pt, padding 2pt → inner slot height 24pt.
 *   - Indicator: `top: 3, bottom: 3` (border 1pt + padding 2pt), `borderRadius: 12` (15 − 3 = 12 exact concentric).
 *   - Indicator carries `selectedGlass()` (`glassEffect: "regular interactive"` on macOS/iOS 26+).
 */
export function Segmented<T extends string>(props: {
  options: readonly { value: T; label: string; count?: number; testID?: string }[];
  value: T;
  onChange: (value: T) => void;
  size?: "small" | "regular";
  fill?: boolean;
  glass?: boolean;
  /** What the choice is for, as screen readers say it. */
  accessibilityLabel?: string;
}) {
  const pointer = platform.idiom === "desktop" || platform.idiom === "mac";
  const spread = !pointer || !!props.fill;
  const border = props.glass ? 0 : 1;
  const inset = props.glass ? 3 : 2;
  const height = props.glass ? 44 : pointer ? (props.size === "small" ? 28 : 30) : props.size === "small" ? 34 : 38;
  const radius = height / 2;
  const itemHeight = height - border * 2 - inset * 2;
  const thumbRadius = itemHeight / 2;
  const offset = border + inset;

  return (
    <Tabs
      orientation="horizontal"
      accessibilityLabel={props.accessibilityLabel}
      style={{
        height,
        flexDirection: "row",
        alignItems: "center",
        alignSelf: spread ? "stretch" : "flex-start",
        padding: inset,
        gap: 2,
        borderRadius: radius,
        borderCurve: "circular",
        backgroundColor: props.glass
          ? alpha(colors.text, fill.rest)
          : isDark()
            ? "rgba(255,255,255,0.045)"
            : "rgba(15,23,42,0.045)",
        borderWidth: border,
        borderColor: props.glass
          ? "transparent"
          : isDark()
            ? "rgba(255,255,255,0.11)"
            : "rgba(15,23,42,0.07)",
      }}
      indicatorStyle={{
        top: offset,
        bottom: offset,
        borderRadius: thumbRadius,
        borderCurve: "circular",
        ...selectedGlass(),
      }}
    >
      <Each of={props.options}>
        {(option) => {
          const active = () => props.value === option().value;
          return (
            <Tab
              testID={option().testID}
              selected={active()}
              onPress={() => {
                if (option().value !== props.value) props.onChange(option().value);
              }}
              hoverStyle={active() ? undefined : { backgroundColor: colors.glassHover }}
              style={{
                ...(spread ? { flexGrow: 1, flexShrink: 1, minWidth: 0, paddingHorizontal: 6 } : { paddingHorizontal: 11 }),
                height: itemHeight,
                borderRadius: thumbRadius,
                borderCurve: "circular",
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "center",
                gap: spread && pointer ? 4 : 5,
                cursor: "default",
                transitionProperty: "background-color, color",
                transitionDuration: duration.quick,
              }}
            >
              <Text
                style={{
                  numberOfLines: 1,
                  fontSize: props.glass ? 15 : pointer ? 12.5 : props.size === "small" ? 13 : 14,
                  fontWeight: active() ? "600" : "500",
                  color: props.glass || active() ? colors.text : colors.muted,
                }}
              >
                {option().label}
              </Text>
              <If when={option().count !== undefined && option().count! > 0}>
                <Text
                  style={{
                    fontSize: pointer ? 11 : 12,
                    fontWeight: "500",
                    color: active() ? colors.muted : colors.faint,
                    fontVariant: ["tabular-nums"],
                  }}
                >
                  {option().count}
                </Text>
              </If>
            </Tab>
          );
        }}
      </Each>
    </Tabs>
  );
}
