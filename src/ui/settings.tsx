/**
 * Unified Nex-style Settings primitives (Section, Card, Row, NavPill, Gradient Tile, Choices).
 *
 * Strict 3-size typographic scale across every Settings page:
 * - Page title: 15pt bold (drawn by the Settings shell title bar)
 * - Section headers, row labels, control values: 13pt
 * - Descriptions, captions, footnotes: 11.5pt (mono identifiers: 12pt)
 */
import type { JSX, ViewStyle } from "nsh";
import { platform, Text, View } from "nsh";
import { Button as BaseButton, Radio, RadioGroup } from "nsh/base";
import { isLiquidMac } from "./glass";
import { Icon, type IconName } from "./icons";
import { alpha, colors, isDark } from "./theme";
import { corner, duration, touch } from "./tokens";

/** Subtle inset hairline between rows inside a settings card. */
export const cardEdge = () => alpha(colors.text, isDark() ? 0.08 : 0.07);

/** The card's surface fill: clean borderless Nex / macOS System Settings elevation. */
export const cardFill = () => (isDark() ? "rgba(255,255,255,0.05)" : "rgba(0,0,0,0.032)");

/**
 * A titled group of settings items on one inset-grouped card, matching Nex's `Section` + `Card`.
 */
export function SettingsGroup(props: { title: string; subtitle?: string; hint?: string; aside?: JSX.Element; testID?: string; children: JSX.Element }) {
  const title = () => (
    <View style={{ paddingHorizontal: 12, gap: 2 }}>
      <Text role="header" style={{ fontSize: touch ? 14 : 13, fontWeight: "600", color: colors.text }}>
        {props.title}
      </Text>
      <If when={props.subtitle}>
        <Text style={{ fontSize: touch ? 12 : 11.5, color: colors.muted }}>{props.subtitle}</Text>
      </If>
    </View>
  );
  return (
    <View testID={props.testID} style={{ gap: 7 }}>
      {props.aside ? (
        <View style={{ flexDirection: "row", alignItems: "flex-end", gap: 8 }}>
          <View style={{ flex: 1 }}>{title()}</View>
          {props.aside}
        </View>
      ) : props.title ? title() : null}
      <View
        style={{
          borderRadius: corner.group,
          borderCurve: "continuous",
          backgroundColor: cardFill(),
          overflow: "hidden",
        }}
      >
        {props.children}
      </View>
      {props.hint ? (
        <Text style={{ paddingHorizontal: 12, fontSize: touch ? 12 : 11.5, lineHeight: touch ? 17 : 16, color: colors.muted }}>
          {props.hint}
        </Text>
      ) : null}
    </View>
  );
}

/**
 * Standard Nex Settings row: optional leading icon/avatar, 13pt label + optional 11.5pt description on the left,
 * right-aligned control on the right, inset 0.5pt top hairline for every row after the first.
 */
export function SettingsRow(props: {
  label: string;
  description?: string;
  control?: JSX.Element;
  leading?: JSX.Element;
  first?: boolean;
  disabled?: boolean;
  onPress?: () => void;
  testID?: string;
  style?: ViewStyle;
}) {
  return (
    <View
      testID={props.testID}
      role={props.onPress ? "button" : undefined}
      onPress={props.disabled ? undefined : props.onPress}
      hoverStyle={props.onPress && !props.disabled ? { backgroundColor: colors.glassHover } : undefined}
      activeStyle={props.onPress && !props.disabled ? { backgroundColor: colors.glassPressed } : undefined}
      style={{
        minHeight: touch ? (props.description ? 54 : 46) : props.description ? 46 : 39,
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        paddingHorizontal: 12,
        paddingVertical: touch ? 10 : 8,
        opacity: props.disabled ? 0.45 : 1,
        cursor: "default",
        transitionProperty: "background-color",
        transitionDuration: duration.quick,
        ...props.style,
      }}
    >
      <If when={!props.first}>
        <View style={{ position: "absolute", top: 0, left: 12, right: 12, height: 0.5, backgroundColor: cardEdge() }} />
      </If>
      <If when={props.leading}>{props.leading}</If>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text style={{ fontSize: touch ? 15 : 13, fontWeight: "400", color: colors.text, numberOfLines: 2 }}>{props.label}</Text>
        <If when={props.description}>
          <Text style={{ fontSize: touch ? 12.5 : 11.5, lineHeight: touch ? 17 : 15.5, color: colors.muted, numberOfLines: 3 }}>{props.description}</Text>
        </If>
      </View>
      <If when={props.control}>{props.control}</If>
    </View>
  );
}

/**
 * Nex's back/forward navigation capsule for the Settings title bar:
 * 34pt capsule with two 28pt circular hit targets and interactive Liquid Glass on macOS 26+.
 */
export function SettingsNavPill(props: {
  canBack: boolean;
  canForward: boolean;
  backLabel?: string;
  forwardLabel?: string;
  onBack: () => void;
  onForward: () => void;
}) {
  const glass = () => isLiquidMac;
  const half = (icon: IconName, label: string, disabled: boolean, onPress: () => void, testID: string) => (
    <BaseButton
      testID={testID}
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      hoverStyle={disabled ? undefined : { backgroundColor: colors.glassHover }}
      activeStyle={disabled ? undefined : { backgroundColor: colors.glassPressed }}
      style={{
        width: 28,
        height: 28,
        borderRadius: 14,
        borderCurve: "circular",
        alignItems: "center",
        justifyContent: "center",
        cursor: "default",
        transitionProperty: "background-color",
        transitionDuration: duration.quick,
      }}
    >
      <Icon name={icon} size={14} weight={2} tint={disabled ? alpha(colors.muted, 0.35) : colors.text} />
    </BaseButton>
  );
  return (
    <View
      desktop={{ windowDrag: false }}
      style={{
        flexDirection: "row",
        alignItems: "center",
        height: 34,
        padding: 2,
        gap: 2,
        borderRadius: 17,
        borderCurve: "circular",
        ...(glass()
          ? {
              glassEffect: "regular interactive" as const,
              backdropFilter: "blur(24px) saturate(1.6)",
              glassTintColor: isDark() ? "rgba(255,255,255,0.06)" : "rgba(255,255,255,0.28)",
            }
          : {
              backgroundColor: colors.field,
              borderWidth: 0.5,
              borderColor: colors.glassRim,
            }),
      }}
    >
      {half("back", props.backLabel ?? "Back", !props.canBack, props.onBack, "settings-back")}
      {half("chevron", props.forwardLabel ?? "Forward", !props.canForward, props.onForward, "settings-forward")}
    </View>
  );
}

/** Category icon palette with top-to-bottom Nex-style luminous gradients. */
export const tileColors = {
  red: "#ff453a",
  orange: "#ff9f0a",
  yellow: "#e5a50a",
  green: "#30d158",
  teal: "#30b0c7",
  blue: "#0a84ff",
  indigo: "#5e5ce6",
  purple: "#bf5af2",
  pink: "#ff375f",
  brown: "#ac8e68",
  gray: "#8e8e93",
  clay: "#d97757",
} as const;
export type TileColor = keyof typeof tileColors;

const tileGradients: Record<TileColor, [string, string]> = {
  red: ["#ff6961", "#d93228"],
  orange: ["#ffb340", "#e08200"],
  yellow: ["#f5c438", "#c98b00"],
  green: ["#45de6d", "#24ad48"],
  teal: ["#4ec8de", "#1e93aa"],
  blue: ["#389bff", "#0069d9"],
  indigo: ["#7b79f5", "#4845cc"],
  purple: ["#d178ff", "#9b3bd1"],
  pink: ["#ff6182", "#d91f48"],
  brown: ["#c2a57e", "#8e714c"],
  gray: ["#a5a8b0", "#767980"],
  clay: ["#e69072", "#bf5e3e"],
};

/** A section's icon: a 20pt rounded square with a subtle top-to-bottom Nex gradient and crisp white glyph. */
export function SettingsTile(props: { icon: IconName; color: TileColor; size?: number }) {
  const s = () => props.size ?? 20;
  const grad = () => {
    const [hi, lo] = tileGradients[props.color];
    return `linear-gradient(180deg, ${hi}, ${lo})`;
  };
  return (
    <View
      style={{
        width: s(),
        height: s(),
        borderRadius: Math.round(s() * 0.25),
        borderCurve: "continuous",
        backgroundColor: tileColors[props.color],
        backgroundImage: grad(),
        boxShadow: "inset 0 0.5px 0 rgba(255,255,255,0.28)",
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <Icon name={props.icon} size={Math.round(s() * 0.6)} tint="#ffffff" weight={2.1} />
    </View>
  );
}

/** One item of a `SettingsGroup`: inset hairline above all but `first`, compact Nex row height, translucent hover. */
export function SettingsItem(props: { first?: boolean; testID?: string; style?: ViewStyle; onPress?: () => void; children: JSX.Element }) {
  return (
    <View
      testID={props.testID}
      onPress={props.onPress}
      role={props.onPress ? "button" : undefined}
      hoverStyle={props.onPress ? { backgroundColor: colors.glassHover } : undefined}
      activeStyle={props.onPress ? { backgroundColor: colors.glassPressed } : undefined}
      style={{
        minHeight: touch ? 46 : 39,
        gap: 10,
        paddingHorizontal: 12,
        paddingVertical: touch ? 10 : 8,
        cursor: "default",
        transitionProperty: "background-color",
        transitionDuration: duration.quick,
        ...props.style,
      }}
    >
      <If when={!props.first}>
        <View style={{ position: "absolute", top: 0, left: 12, right: 12, height: 0.5, backgroundColor: cardEdge() }} />
      </If>
      {props.children}
    </View>
  );
}

/** One choice of a `SettingsChoices` group. */
export type SettingsChoice = { id: string; label: string; detail?: string; testID?: string };

/**
 * A group of exclusive choices as rows of a `SettingsGroup`: inset hairlines, quiet glass hover, crisp check.
 */
export function SettingsChoices(props: { label: string; choices: SettingsChoice[]; selected: string | null; onPick: (id: string) => void }) {
  return (
    <RadioGroup>
      <Each of={props.choices} key={(c) => c.id}>
        {(c, i) => (
          <Radio
            testID={c().testID}
            checked={c().id === props.selected}
            onChange={() => props.onPick(c().id)}
            accessibilityLabel={c().label}
            hoverStyle={{ backgroundColor: colors.glassHover }}
            activeStyle={{ backgroundColor: colors.glassPressed }}
            style={{
              minHeight: touch ? 44 : 38,
              flexDirection: "row",
              alignItems: "center",
              gap: 12,
              paddingHorizontal: 12,
              paddingVertical: 8,
              cursor: "default",
              transitionProperty: "background-color",
              transitionDuration: duration.quick,
            }}
          >
            <If when={i() > 0}>
              <View style={{ position: "absolute", top: 0, left: 12, right: 12, height: 0.5, backgroundColor: cardEdge() }} />
            </If>
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={{ fontSize: touch ? 15 : 13, color: colors.text }}>{c().label}</Text>
              <If when={c().detail}>
                <Text style={{ fontSize: touch ? 12.5 : 11.5, color: colors.muted }}>{c().detail}</Text>
              </If>
            </View>
            <View style={{ width: 20, alignItems: "center" }}>
              <If when={c().id === props.selected}>
                <View testID={`choice-check-${c().testID}`}><Icon name="check" size={14} tint={colors.info} /></View>
              </If>
            </View>
          </Radio>
        )}
      </Each>
    </RadioGroup>
  );
}

/** Ensure unused platform import warning never occurs when tree-shaken. */
export const _settingsPlatform = platform.os;
