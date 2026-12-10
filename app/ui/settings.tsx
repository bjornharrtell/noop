/** Settings: a titled group of items, each item a row that answers the pointer. */
import type { JSX, ViewStyle } from "nsh";
import { Text, View } from "nsh";
import { Radio, RadioGroup } from "nsh/base";
import { Icon, type IconName } from "./icons";
import { alpha, colors } from "./theme";
import { corner, duration, fill, font, touch } from "./tokens";

/** The settings card's edge and dividers: lighter than `colors.line`, which read too heavy on a large card. */
export const cardEdge = () => alpha(colors.text, 0.08);

/**
 * A titled group of settings items on one card, as the system's Settings: a bold title above, the rows on one filled
 * surface with no edge, and the `hint` as a footnote under it. `aside` sits at the title's end (a count, a quiet action);
 * an empty `title` leaves the card under the page's own heading.
 */
export function SettingsGroup(props: { title: string; hint?: string; aside?: JSX.Element; testID?: string; children: JSX.Element }) {
  const title = () => <Text style={{ paddingHorizontal: 4, fontSize: 14.5, fontWeight: "600", color: colors.text }}>{props.title}</Text>;
  return (
    <View testID={props.testID} style={{ gap: 8 }}>
      {props.aside ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <View style={{ flex: 1 }}>{title()}</View>
          {props.aside}
        </View>
      ) : props.title ? title() : null}
      <View style={{ borderRadius: corner.field + 4, borderCurve: "continuous", backgroundColor: cardFill(), overflow: "hidden" }}>{props.children}</View>
      {props.hint ? <Text style={{ paddingHorizontal: 4, fontSize: 12.5, lineHeight: 18, color: colors.muted }}>{props.hint}</Text> : null}
    </View>
  );
}

/** The filled surface of a settings card: a shade off the page, in light and dark. */
export const cardFill = () => alpha(colors.text, 0.04);

/** The colors of the settings sections' icon tiles (the system's Settings palette). */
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

/** A section's icon: a white glyph on a rounded colored square, as in the system's Settings. */
export function SettingsTile(props: { icon: IconName; color: TileColor; size?: number }) {
  const s = () => props.size ?? 22;
  return (
    <View style={{ width: s(), height: s(), borderRadius: s() * 0.27, borderCurve: "continuous", backgroundColor: tileColors[props.color], alignItems: "center", justifyContent: "center" }}>
      <Icon name={props.icon} size={Math.round(s() * 0.62)} tint="#ffffff" weight={2.2} />
    </View>
  );
}

/** One item of a `SettingsGroup`: a hairline above all but the `first`, and a ghost hover fill under the pointer. */
export function SettingsItem(props: { first?: boolean; testID?: string; style?: ViewStyle; onPress?: () => void; children: JSX.Element }) {
  return (
    <View
      testID={props.testID}
      onPress={props.onPress}
      role={props.onPress ? "button" : undefined}
      hoverStyle={{ backgroundColor: alpha(colors.text, fill.ghostHover / 2) }}
      style={{
        gap: 12,
        paddingHorizontal: 14,
        paddingVertical: 11,
        borderTopWidth: props.first ? 0 : 0.5,
        borderTopColor: cardEdge(),
        transitionProperty: "background-color",
        transitionDuration: duration.quick,
        ...props.style,
      }}
    >
      {props.children}
    </View>
  );
}

/** One choice of a `SettingsChoices` group. */
export type SettingsChoice = { id: string; label: string; detail?: string; testID?: string };

/**
 * A group of exclusive choices (a language, a mode) as rows of a `SettingsGroup`: the picked one checked, each row
 * taking the ghost hover fill.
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
            hoverStyle={{ backgroundColor: alpha(colors.text, fill.ghostHover / 2) }}
            activeStyle={{ backgroundColor: alpha(colors.text, fill.ghostPress / 2) }}
            style={{
              minHeight: touch ? 44 : 38, flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 14, paddingVertical: 8,
              borderTopWidth: i() === 0 ? 0 : 0.5, borderTopColor: cardEdge(),
              transitionProperty: "background-color", transitionDuration: duration.quick,
            }}
          >
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={{ fontSize: font.sm, color: colors.text }}>{c().label}</Text>
              <If when={c().detail}>
                <Text style={{ fontSize: font.xs, color: colors.muted }}>{c().detail}</Text>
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
