/**
 * Noop's base controls. App code composes these and does not restyle them: a new look goes here, once.
 * API in gpui-component's shape: an enum `variant` and `size`, positive flags (`loading`, `selected`, `checked`).
 * Look in ReUI / shadcn's: flat fills, no decorative edges, the radius ladder of `tokens.ts`.
 *
 * States, the same on every control: hover is a whisper of the text color (`fill.hover`), a press a step more
 * (`fill.press`), keyboard focus a ring (`focusRing`; a text field's focus only strengthens its edge, `fieldFocus`),
 * disabled half strength with no hover or press.
 */
import type { InputRef, JSX, ViewStyle } from "nsh";
import { signal, Text, View } from "nsh";
import { Input as BaseInput, NumberInput as BaseNumberInput, OtpInput, type OtpInputRef, Switch as BaseSwitch } from "nsh/base";
import { Icon, type IconName } from "./icons";
import { hasLiquidGlass, liquidGlassButton } from "./glass";
import { alpha, colors, fieldFocus, focusRing, isDark, motion, tints } from "./theme";
import { controlFont, controlMetrics, corner, duration, edge, fill, font, leading, press as give, size, space, touch } from "./tokens";
import { follow, Spinner } from "./index";
import { Tooltip } from "./tooltip";

export type ButtonVariant = "primary" | "secondary" | "outline" | "ghost" | "danger" | "tinted" | "success";
export type ButtonSize = "sm" | "md";

/** The text color at `a`: the quiet fills of controls. */
const wash = (a: number): ViewStyle => ({ backgroundColor: alpha(colors.text, a) });

/** How strong a disabled control is drawn. */
const DISABLED = 0.45;

/** The metrics of a button size: frame, padding, gap, icon and type move together (`controlMetrics`). */
const metrics = controlMetrics;

/** A labelled button. `primary` is the one main action of an area; `outline` a quiet secondary choice. */
export function Button(props: {
  label: string;
  variant?: ButtonVariant;
  size?: ButtonSize;
  icon?: IconName;
  /** A key shown before the label (a shortcut, a number to press). */
  kbd?: string;
  /** A short faint note below the label, sharing its available width. */
  note?: string;
  /** Work started by it is going on: a spinner in the icon's place, no presses. */
  loading?: boolean;
  disabled?: boolean;
  /** The option the owner picked: a blue check at the end and a selected fill, not dimmed. */
  checked?: boolean;
  /** Grows to share a row with its siblings. */
  grow?: boolean;
  /** An outline button's color: the label and edge take the accent (the main action) or danger (a destructive one). */
  tone?: "accent" | "danger";
  /** Capsule shape (Nex action pills). */
  pill?: boolean;
  /** Native Apple Liquid Glass interactive capsule surface (PR decision bar, floating actions). */
  glass?: boolean;
  onPress: () => void;
  testID?: string;
  accessibilityLabel?: string;
}) {
  const variant = () => props.variant ?? "secondary";
  const m = () => metrics(props.size === "sm");
  const over = signal(false);
  const idle = () => props.disabled || props.loading;
  const toned = () => (props.tone === "danger" ? colors.danger : props.tone === "accent" ? colors.accent : null);
  const hasBorder = () => !props.glass && !props.checked && variant() === "outline";
  const fg = () => {
    if (props.checked) return colors.text;
    if (toned()) return toned()!;
    switch (variant()) {
      case "primary":
        return colors.onAccent;
      case "success":
        return colors.prApprovedFg;
      case "tinted":
        return colors.accent;
      case "danger":
        return colors.danger;
      case "ghost":
        // A ghost button's label comes up to full strength under the pointer, as its fill comes in.
        return props.glass || (over() && !idle()) ? colors.text : colors.muted;
      default:
        return colors.text;
    }
  };
  const look = (): ViewStyle => {
    if (props.glass && !props.checked) return liquidGlassButton(variant(), !!idle());
    // the picked option: a clean borderless blue tonal wash + check mark
    if (props.checked) return { backgroundColor: alpha(colors.info, isDark() ? 0.16 : 0.09), borderWidth: 0, borderColor: "transparent" };
    switch (variant()) {
      case "primary":
        return { backgroundColor: colors.accentFill, borderWidth: 0, borderColor: "transparent" };
      case "success":
        return { backgroundColor: colors.prApproved, borderWidth: 0, borderColor: "transparent" };
      case "tinted":
        return { backgroundColor: colors.buttonTinted, borderWidth: 0, borderColor: "transparent" };
      // borderless Nex tonal surface: reads cleanly on both white backgrounds and soft-tinted decision cards
      case "secondary":
        return { backgroundColor: alpha(colors.text, isDark() ? 0.085 : 0.055), borderWidth: 0, borderColor: "transparent" };
      case "outline":
        return { backgroundColor: "transparent", borderWidth: 1, borderColor: toned() ? alpha(toned()!, 0.45) : alpha(colors.text, edge.rest) };
      case "ghost":
        return { backgroundColor: "transparent", borderWidth: 0, borderColor: "transparent" };
      case "danger":
        return { backgroundColor: tints.danger, borderWidth: 0, borderColor: "transparent" };
    }
  };
  const hover = (): ViewStyle | undefined => {
    if (idle() || props.checked) return undefined;
    if (props.glass) {
      if (hasLiquidGlass) return undefined;
      return variant() === "primary" || variant() === "success" ? { opacity: 0.92 } : { backgroundColor: isDark() ? "rgba(255,255,255,0.14)" : "rgba(255,255,255,0.96)" };
    }
    switch (variant()) {
      case "primary":
      case "success":
        return { opacity: 0.90 };
      case "tinted":
        return { backgroundColor: colors.buttonTintedHover };
      case "danger":
        return { backgroundColor: alpha(colors.danger, 0.16) };
      case "secondary":
        return { backgroundColor: alpha(colors.text, isDark() ? 0.13 : 0.09) };
      case "outline":
        return toned() ? { backgroundColor: alpha(toned()!, 0.08), borderColor: alpha(toned()!, 0.7) } : { ...wash(fill.ghostHover / 2), borderColor: alpha(colors.text, edge.hover) };
      default:
        return wash(fill.ghostHover);
    }
  };
  const press = (): ViewStyle | undefined => {
    if (idle() || props.checked) return undefined;
    if (props.glass) {
      if (hasLiquidGlass) return {};
      return variant() === "primary" || variant() === "success" ? { opacity: 0.82 } : { opacity: 0.88 };
    }
    switch (variant()) {
      case "primary":
      case "success":
        return { opacity: 0.80 };
      case "tinted":
        return { opacity: 0.84 };
      case "danger":
        return { backgroundColor: alpha(colors.danger, 0.22) };
      case "secondary":
        return { backgroundColor: alpha(colors.text, isDark() ? 0.17 : 0.12) };
      case "outline":
        return toned() ? { backgroundColor: alpha(toned()!, 0.14), borderColor: alpha(toned()!, 0.7), boxShadow: "none" } : { ...wash(fill.ghostPress / 2), borderColor: alpha(colors.text, edge.hover), boxShadow: "none" };
      default:
        return wash(fill.ghostPress);
    }
  };
  return (
    <View
      role="button"
      testID={props.testID}
      accessibilityLabel={props.accessibilityLabel}
      accessibilityState={{ disabled: !!props.disabled, ...(props.checked ? { checked: true } : {}) }}
      onPress={() => !idle() && props.onPress()}
      onMouseEnter={() => over.set(true)}
      onMouseLeave={() => over.set(false)}
      hoverStyle={hover()}
      activeStyle={idle() || props.checked ? undefined : { ...press(), transform: [{ scale: give.control }] }}
      // a primary button's fill is the ring's own tone, so its focus shows as the halo
      focusStyle={focusRing(0, variant() === "primary" && !props.checked)}
      style={{
        minHeight: m().height,
        maxWidth: "100%",
        flexShrink: props.pill || props.glass ? 0 : 1,
        flexGrow: props.grow ? 1 : 0,
        flexDirection: "row",
        // top-aligned when a note wraps; optically centered for single-line pills & controls
        alignItems: props.note ? "flex-start" : "center",
        justifyContent: props.grow ? "center" : "flex-start",
        gap: m().gap,
        paddingHorizontal: props.pill || props.glass ? m().padX + 2 : m().padX,
        paddingVertical: (m().height - m().line) / 2 - (hasBorder() ? 1 : 0),
        borderRadius: props.pill || props.glass ? m().height / 2 : corner.control,
        borderCurve: props.pill || props.glass ? "circular" : "continuous",
        borderWidth: hasBorder() ? 1 : 0,
        opacity: props.disabled && !props.checked ? DISABLED : 1,
        cursor: "default",
        transitionProperty: "background-color, border-color, box-shadow, opacity, transform",
        transitionDuration: duration.settle,
        transitionTimingFunction: "ease-out",
        ...look(),
      }}
    >
      <If when={props.kbd}>
        <Kbd keys={props.kbd!} inverted={(variant() === "primary" || variant() === "success") && !props.checked} />
      </If>
      <If when={props.loading}>
        <View style={{ marginTop: props.note ? (m().line - m().icon) / 2 + 1 : 0 }}><Spinner size={m().icon - 2} tint={fg()} /></View>
      </If>
      <If when={!props.loading && !props.checked && props.icon}>
        <View style={{ marginTop: props.note ? (m().line - m().icon) / 2 : 0 }}><Icon name={props.icon!} size={m().icon} tint={fg()} /></View>
      </If>
      <View style={{ flexShrink: props.pill ? 0 : 1, minWidth: 0, gap: 2 }}>
        <Text style={{ textAlign: props.grow ? "center" : "left", fontSize: m().font, lineHeight: m().line, fontWeight: "500", color: fg(), numberOfLines: props.pill ? 1 : undefined }}>{props.label}</Text>
        <If when={props.note}>
          <Text style={{ fontSize: font.sm, lineHeight: leading.sm, color: variant() === "primary" && !props.checked ? alpha(colors.onAccent, 0.7) : colors.faint }}>{props.note}</Text>
        </If>
      </View>
      {/* the picked option: a blue check at the end */}
      <If when={props.checked}>
        <View style={{ marginTop: (m().line - m().icon) / 2 }}><Icon name="check" size={m().icon} tint={colors.info} /></View>
      </If>
    </View>
  );
}

/**
 * An icon-only button. `ghost` (default) is the square quiet button of toolbars and the sidebar, in two sizes;
 * `primary` the composer's round send, which keeps its circle. `label` is its accessible name and tooltip.
 */
export function IconButton(props: {
  icon: IconName;
  label: string;
  variant?: "ghost" | "primary";
  size?: ButtonSize;
  shortcut?: string;
  /** Shows as on (an open panel, a toggled mode). */
  selected?: boolean;
  disabled?: boolean;
  /** Show `label` as a tooltip on hover (default on with a pointer). */
  tooltip?: boolean;
  /**
   * A swapped icon pops in (default). Off for a toggle whose press also resizes the layout around it (maximize ⇄ restore):
   * the pop's transform transition ran alongside the layout animation, so that one glyph slid on its own path.
   */
  pop?: boolean;
  onPress: () => void;
  testID?: string;
}) {
  const primary = () => props.variant === "primary";
  const sm = () => props.size === "sm";
  // the same scale, fills, corner and press as `Button` (gpui-kit's icon-only button): a square of the size's height
  const m = () => metrics(sm());
  const box = () => (primary() ? (touch ? 44 : 36) : m().height);
  const glyph = () => m().icon;
  const over = signal(false);
  const showTip = () => !touch && props.tooltip !== false;
  // The glyph comes up from muted to the text color under the pointer and while selected.
  const tint = () => (props.selected || (over() && !props.disabled) ? colors.text : colors.muted);
  return (
    <View
      role="button"
      testID={props.testID}
      accessibilityLabel={props.label}
      accessibilityState={props.disabled ? { disabled: true } : props.selected === undefined ? undefined : { selected: props.selected }}
      onPress={() => !props.disabled && props.onPress()}
      onMouseEnter={() => over.set(true)}
      onMouseLeave={() => over.set(false)}
      tooltip={showTip() ? <Tooltip label={props.label} shortcut={props.shortcut} /> : undefined}
      hoverStyle={props.disabled ? undefined : primary() ? { opacity: 0.88 } : wash(fill.ghostHover)}
      activeStyle={props.disabled ? undefined : { ...(primary() ? { opacity: 0.78 } : wash(fill.ghostPress)), transform: [{ scale: give.control }] }}
      focusStyle={focusRing()}
      style={{
        width: box(),
        height: box(),
        flexShrink: 0,
        alignItems: "center",
        justifyContent: "center",
        borderRadius: primary() ? box() / 2 : corner.control,
        borderCurve: "continuous",
        borderWidth: 1,
        borderColor: "transparent",
        opacity: props.disabled ? DISABLED : 1,
        cursor: "default",
        transitionProperty: "background-color, opacity, transform",
        transitionDuration: duration.settle,
        transitionTimingFunction: "ease-out",
        ...(props.selected && !primary() ? wash(fill.selected) : {}),
      }}
    >
      <If when={primary()} else={<Glyph name={props.icon} size={glyph()} tint={tint()} pop={props.pop !== false} />}>
        <View style={{ width: touch ? 32 : 28, height: touch ? 32 : 28, borderRadius: touch ? 16 : 14, alignItems: "center", justifyContent: "center", backgroundColor: colors.accentFill }}>
          <Icon name={props.icon} size={touch ? 18 : 16} tint={colors.onAccent} />
        </View>
      </If>
    </View>
  );
}

/**
 * An icon button's glyph: when it swaps (copy → check), the new one pops in from a little smaller. A single icon is kept and re-scaled
 * in place: swapping keyed children let the outgoing glyph linger beside the incoming one, so copy and check showed overlapped.
 */
function Glyph(props: { name: IconName; size: number; tint: string; pop: boolean }) {
  const pop = signal(false);
  let last = props.name;
  let t: ReturnType<typeof setTimeout> | undefined;
  const name = () => {
    const n = props.name;
    if (n !== last) {
      last = n;
      if (!props.pop) return n;
      pop.set(true);
      clearTimeout(t);
      t = setTimeout(() => pop.set(false), 16);
    }
    return n;
  };
  return (
    <View
      style={{
        width: props.size,
        height: props.size,
        alignItems: "center",
        justifyContent: "center",
        opacity: pop() ? 0 : 1,
        transform: [{ scale: pop() ? 0.6 : 1 }],
        transitionProperty: pop() ? "none" : "opacity, transform",
        transitionDuration: duration.settle,
        transitionTimingFunction: "ease-out",
      }}
    >
      <Icon name={name()} size={props.size} tint={props.tint} />
    </View>
  );
}

export type BadgeVariant = "neutral" | "accent" | "info" | "warn" | "danger" | "success";

/** A short tag: a tone's tint behind its color, or `solid` for high-contrast scannable status pills (Approved / Request Changes). */
export function Badge(props: { label: string; variant?: BadgeVariant; size?: "sm"; solid?: boolean; pill?: boolean; icon?: IconName; testID?: string }) {
  const sm = () => props.size === "sm";
  const v = () => props.variant ?? "neutral";
  const fg = () => {
    if (props.solid) {
      if (v() === "success") return colors.prApprovedFg;
      if (v() === "danger") return colors.prRcFg;
      if (v() === "accent" || v() === "info") return colors.onAccent;
    }
    return v() === "neutral" ? colors.muted : v() === "accent" ? colors.text : v() === "success" ? colors.up : colors[v() as "info" | "warn" | "danger"];
  };
  const bg = () => {
    if (props.solid) {
      if (v() === "success") return colors.prApproved;
      if (v() === "danger") return colors.prRc;
      if (v() === "accent" || v() === "info") return colors.accentFill;
    }
    return v() === "neutral" ? alpha(colors.text, fill.rest) : v() === "success" ? tints.up : tints[v() as "accent" | "info" | "warn" | "danger"];
  };
  const h = () => (sm() ? 18 : 22);
  return (
    <View testID={props.testID} style={{ height: h(), paddingHorizontal: props.pill ? (sm() ? 7 : 9) : (sm() ? 5 : space.sm), flexDirection: "row", alignItems: "center", gap: 4, borderRadius: props.pill ? h() / 2 : corner.badge, borderCurve: props.pill ? "circular" : "continuous", backgroundColor: bg(), flexShrink: 0 }}>
      <If when={props.icon}><Icon name={props.icon!} size={sm() ? 11 : 12} tint={fg()} /></If>
      <Text style={{ fontSize: sm() ? 11 : font.badge, lineHeight: sm() ? 14 : leading.badge, fontWeight: props.solid ? "600" : "500", color: fg() }}>{props.label}</Text>
    </View>
  );
}

/**
 * A count (unread messages, decisions waiting), a small round pill: `accent` is the filled one that asks to be seen, `neutral` a quiet
 * number. Over 99 it reads `99+`.
 */
export function Count(props: { value: number | string; variant?: "accent" | "neutral" | "success" | "warn"; testID?: string; accessibilityLabel?: string }) {
  const bg = () => {
    switch (props.variant) {
      case "neutral": return alpha(colors.text, fill.rest);
      case "success": return colors.up;
      case "warn": return colors.warn;
      default: return colors.accentFill;
    }
  };
  const fg = () => {
    switch (props.variant) {
      case "neutral": return colors.muted;
      case "success":
      case "warn": return "#ffffff";
      default: return colors.onAccent;
    }
  };
  return (
    <View
      testID={props.testID}
      accessibilityLabel={props.accessibilityLabel}
      style={{
        minWidth: 16,
        height: 16,
        paddingHorizontal: 4,
        alignItems: "center",
        justifyContent: "center",
        borderRadius: 8,
        borderCurve: "continuous",
        backgroundColor: bg(),
      }}
    >
      <Text style={{ fontSize: 10.5, lineHeight: 14, fontWeight: "600", color: fg(), fontVariant: ["tabular-nums"] }}>
        {typeof props.value === "number" && props.value > 99 ? "99+" : String(props.value)}
      </Text>
    </View>
  );
}

/** A status: running blue, waiting yellow, online / done green, error red; queued and idle are grey. */
export type IndicatorStatus = "online" | "running" | "queued" | "waiting" | "done" | "idle" | "error";

/** The color of a status, for anything else that shows one (a task chip's dot). */
export const statusColor = (status: IndicatorStatus): string =>
  ({ online: colors.up, running: colors.info, queued: colors.muted, waiting: colors.pending, done: colors.up, idle: colors.faint, error: colors.danger })[status];

/** A status dot. */
export function Indicator(props: { status: IndicatorStatus }) {
  return <View accessibilityLabel={props.status} style={{ width: 8, height: 8, borderRadius: 4, flexShrink: 0, backgroundColor: statusColor(props.status) }} />;
}

/** A task's state as a 12px mark, so state reads by shape as well as color: queued a dashed ring, waiting a ring,
 *  running a ring with a dot, done / failed a filled disc with a check / cross, cancelled a faint ring with a cross. */
export function TaskMark(props: { state?: string }) {
  const s = () => props.state ?? "";
  const tone = () => statusColor(({ active: "running", failed: "error", done: "done", cancelled: "idle", inbox: "queued" } as Record<string, IndicatorStatus>)[s()] ?? "waiting");
  const ring = (extra: ViewStyle = {}): ViewStyle => ({ width: 12, height: 12, borderRadius: 6, flexShrink: 0, borderWidth: 1.5, borderColor: tone(), alignItems: "center", justifyContent: "center", ...extra });
  return (
    <View accessibilityLabel={s() || "idle"}>
      {s() === "done" || s() === "failed"
        ? <View style={ring({ borderWidth: 0, backgroundColor: tone() })}><Icon name={s() === "done" ? "check" : "close"} size={8} tint={colors.background} /></View>
        : s() === "active"
          ? <View style={ring()}><View style={{ width: 5, height: 5, borderRadius: 2.5, backgroundColor: tone() }} /></View>
          : s() === "cancelled"
            ? <View style={ring()}><Icon name="close" size={7} tint={tone()} /></View>
            : <View style={ring(s() === "inbox" ? { borderStyle: "dashed" } : {})} />}
    </View>
  );
}

/** A key, or keys: `1`, `Enter`, `⌘K`. `inverted` sits on a filled (primary) surface. */
export function Kbd(props: { keys: string; inverted?: boolean }) {
  return (
    <View
      style={{
        minWidth: 18,
        height: 18,
        paddingHorizontal: 5,
        alignItems: "center",
        justifyContent: "center",
        borderRadius: 5,
        borderCurve: "continuous",
        backgroundColor: props.inverted ? alpha(colors.onAccent, 0.22) : alpha(colors.text, fill.rest),
      }}
    >
      <Text style={{ fontSize: 11, lineHeight: 14, fontWeight: "600", color: props.inverted ? colors.onAccent : colors.muted, fontVariant: ["tabular-nums"] }}>{props.keys}</Text>
    </View>
  );
}

/**
 * A hairline. In flow by default (`vertical` for a column divider); `top` lays it on the top edge of a row instead,
 * inset `inset` points from the leading side (16 by default), so stacked rows read as one list.
 */
export function Separator(props: { vertical?: boolean; top?: boolean; inset?: number }) {
  return (
    <View
      style={
        props.top
          ? { position: "absolute", top: 0, left: props.inset ?? 16, right: 0, height: 0.5, backgroundColor: colors.line }
          : props.vertical
            ? { width: 0.5, alignSelf: "stretch", backgroundColor: colors.line }
            : { height: 0.5, marginLeft: props.inset ?? 0, backgroundColor: colors.line }
      }
    />
  );
}

/** Room to press around a switch, on every side, without taking more room: on touch 26 + 2 × 9 = 44. */
const SWITCH_SLOP = touch ? 9 : 8;

/**
 * An on / off switch: a flat track whose color springs to green, and a round knob whose checked position comes from
 * layout (a leading margin), so it moves to the trailing end in place. 32 × 18 with a pointer, 44 × 26 on a touch screen.
 */
export function Switch(props: { checked: boolean; onChange: (checked: boolean) => void; label?: string; disabled?: boolean; testID?: string }) {
  const [width, height, inset] = touch ? [44, 26, 2] : [36, 20, 2];
  const knob = height - 2 * inset;
  const travel = width - 2 * inset - knob;
  const t = follow(() => (props.checked ? 1 : 0), motion.move);
  return (
    <BaseSwitch
      testID={props.testID}
      checked={props.checked}
      disabled={props.disabled}
      onChange={({ checked }) => props.onChange(checked)}
      accessibilityLabel={props.label}
      hoverStyle={{ opacity: 0.90 }}
      activeStyle={{ opacity: 0.80 }}
      disabledStyle={{ opacity: DISABLED }}
      // The ring lies around the track, inside the room to press; a switch has no edge to tint, so the halo is the ring.
      focusStyle={focusRing(-SWITCH_SLOP, true)}
      style={{ margin: -SWITCH_SLOP, padding: SWITCH_SLOP, borderRadius: height / 2 + SWITCH_SLOP, cursor: "default" }}
      trackStyle={{
        width,
        height,
        padding: inset,
        borderRadius: height / 2,
        borderCurve: "circular",
        backgroundColor: t.interpolate({ inputRange: [0, 1], outputRange: [colors.track, colors.switchOn] }),
      }}
      thumbStyle={{
        width: knob,
        height: knob,
        borderRadius: knob / 2,
        borderCurve: "circular",
        backgroundColor: colors.knob,
        boxShadow: "0 1px 2px rgba(0,0,0,0.28), 0 0 1px rgba(0,0,0,0.18)",
        transform: [{ translateX: props.checked ? travel : 0 }],
        transitionProperty: "transform",
        transitionDuration: 160,
        transitionTimingFunction: "spring(700, 38)",
      }}
    />
  );
}

/** A one-line text field in the field look: the radius ladder's `field` step, as tall as a `md` button. */
export function Input(props: {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  /** Hides what is typed (a password, a code). */
  masked?: boolean;
  readonly?: boolean;
  onSubmit?: () => void;
  /** The system corrects misspelled words, for a field of prose. Off by default: fields hold names, addresses and keys. */
  autoCorrect?: boolean;
  /** Takes the keyboard focus once shown. */
  autoFocus?: boolean;
  testID?: string;
  accessibilityLabel?: string;
  /** Layout only (`flex`, a width): the look is the field's. */
  style?: ViewStyle;
}): JSX.Element {
  return (
    <BaseInput
      testID={props.testID}
      value={props.value}
      placeholder={props.placeholder}
      masked={props.masked}
      readonly={props.readonly}
      autoFocus={props.autoFocus}
      autoComplete="off"
      autoCorrect={props.autoCorrect ?? false}
      accessibilityLabel={props.accessibilityLabel ?? props.placeholder}
      class="placeholder:text-faint"
      onChange={({ value }) => props.onChange(value)}
      onSubmit={() => props.onSubmit?.()}
      hoverStyle={{ borderColor: alpha(colors.text, 0.28) }}
      focusStyle={fieldFocus()}
      style={{
        minHeight: size.field,
        paddingHorizontal: space.lg,
        borderRadius: corner.field,
        borderCurve: "continuous",
        borderWidth: 1,
        borderColor: colors.fieldBorder,
        backgroundColor: colors.field,
        color: colors.text,
        fontSize: controlFont,
        transitionProperty: "border-color",
        transitionDuration: duration.quick,
        ...props.style,
      }}
    />
  );
}

/**
 * A search box in the field look: a magnifier at the leading edge, the query, and at the trailing edge a spinner
 * while results load, else a clear button once there is text. Return searches (the keyboard's Search key on phones);
 * `hint` names that key at the trailing edge on desktops while the typed query has not been searched yet.
 */
export function SearchField(props: {
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  /** Empties the field; also what the clear button does. */
  onClear: () => void;
  placeholder?: string;
  /** The clear button's accessible name, in the app's language. */
  clearLabel?: string;
  loading?: boolean;
  /** Show the Return hint (the query differs from what was searched). */
  hint?: boolean;
  /** Capsule search field style (Nex settings sidebar). */
  pill?: boolean;
  /** Focus the input when mounted (e.g. toggling PR search open). */
  autoFocus?: boolean;
  /** Ref to the inner input for programmatic focus. */
  inputRef?: (r: InputRef) => void;
  testID?: string;
  /** Layout only. */
  style?: ViewStyle;
}): JSX.Element {
  const over = signal(false);
  const pill = () => !!props.pill;
  return (
    <View
      hoverStyle={{ borderColor: pill() ? colors.glassRim : alpha(colors.text, 0.28) }}
      focusWithinStyle={fieldFocus()}
      style={{
        minHeight: pill() && !touch ? 28 : size.field,
        flexDirection: "row",
        alignItems: "center",
        gap: pill() ? 6 : space.md,
        paddingLeft: pill() ? 10 : space.lg,
        paddingRight: space.sm,
        borderRadius: pill() ? 999 : corner.field,
        borderCurve: pill() ? "circular" : "continuous",
        borderWidth: pill() ? 0.5 : 1,
        borderColor: pill() ? colors.glassRim : colors.fieldBorder,
        backgroundColor: pill() ? alpha(colors.text, 0.055) : colors.field,
        transitionProperty: "border-color",
        transitionDuration: duration.quick,
        ...props.style,
      }}
    >
      <Icon name="search" size={touch ? 18 : 15} tint={colors.faint} />
      <BaseInput
        ref={props.inputRef}
        testID={props.testID}
        autoFocus={props.autoFocus}
        value={props.value}
        placeholder={props.placeholder}
        accessibilityLabel={props.placeholder}
        returnKeyType="search"
        submitBehavior="submit"
        autoComplete="off"
        autoCapitalize="none"
        autoCorrect={false}
        class="placeholder:text-faint"
        onChange={({ value }) => props.onChange(value)}
        onSubmit={() => props.onSubmit()}
        style={{ flex: 1, alignSelf: "stretch", color: colors.text, fontSize: controlFont, backgroundColor: "transparent", borderWidth: 0 }}
      />
      {props.loading ? (
        <View style={{ width: 24, alignItems: "center" }}><Spinner size={14} tint={colors.faint} /></View>
      ) : (
        <>
          {!touch && props.hint && props.value.trim() ? <Kbd keys="↵" /> : null}
          {props.value ? (
            <View
              role="button"
              accessibilityLabel={props.clearLabel ?? "Clear"}
              testID={props.testID ? `${props.testID}-clear` : undefined}
              onPress={() => props.onClear()}
              onMouseEnter={() => over.set(true)}
              onMouseLeave={() => over.set(false)}
              style={{
                width: touch ? 32 : 24,
                height: touch ? 32 : 24,
                alignItems: "center",
                justifyContent: "center",
                borderRadius: (touch ? 32 : 24) / 2,
                backgroundColor: over() ? alpha(colors.text, fill.hover) : "transparent",
              }}
            >
              <Icon name="close" size={touch ? 16 : 13} tint={colors.muted} />
            </View>
          ) : null}
        </>
      )}
    </View>
  );
}

/**
 * A number typed or stepped (`nsh/base`'s `NumberInput`) in the field's frame: the value in the middle, a minus and a
 * plus at the ends, each set off by a hairline and taking the ghost fills, as gpui-component's `NumberInput`.
 */
export function NumberField(props: {
  value: number;
  onChange: (value: number) => void;
  min?: number;
  max?: number;
  step?: number;
  disabled?: boolean;
  testID?: string;
  accessibilityLabel?: string;
}) {
  const h = touch ? size.field : 26;
  const steps = "hover:bg-foreground/8 active:bg-foreground/14 disabled:opacity-35";
  if (!touch) {
    // Nex-style compact stepper: crisp 76×26 field with stacked micro steppers on the right
    return (
      <BaseNumberInput
        testID={props.testID}
        accessibilityLabel={props.accessibilityLabel}
        value={props.value}
        min={props.min}
        max={props.max}
        step={props.step}
        controlsRight
        disabled={props.disabled}
        onChange={({ value }) => value != null && props.onChange(value)}
        hoverStyle={{ borderColor: alpha(colors.text, edge.hover) }}
        focusStyle={fieldFocus()}
        style={{
          flexDirection: "row",
          alignItems: "stretch",
          width: 76,
          height: h,
          overflow: "hidden",
          borderRadius: 6,
          borderCurve: "continuous",
          borderWidth: 0.5,
          borderColor: alpha(colors.text, edge.rest),
          backgroundColor: colors.field,
          opacity: props.disabled ? DISABLED : 1,
          transitionProperty: "border-color",
          transitionDuration: duration.quick,
        }}
        inputStyle={{ flex: 1, paddingHorizontal: 8, textAlign: "right", fontSize: 13, color: colors.text, fontVariant: ["tabular-nums"] }}
        controlsStyle={{ width: 18, height: "100%", borderLeftWidth: 0.5, borderLeftColor: alpha(colors.text, fill.rest) }}
        incrementButtonClass={steps}
        decrementButtonClass={steps}
        incrementButtonStyle={{ flex: 1, alignItems: "center", justifyContent: "center" }}
        decrementButtonStyle={{ flex: 1, alignItems: "center", justifyContent: "center", borderTopWidth: 0.5, borderTopColor: alpha(colors.text, fill.rest) }}
        incrementButton={<View testID={props.testID && `${props.testID}-inc`}><Icon name="chevron-up" size={9} tint={colors.muted} /></View>}
        decrementButton={<View testID={props.testID && `${props.testID}-dec`}><Icon name="chevron-down" size={9} tint={colors.muted} /></View>}
      />
    );
  }
  const stepStyle = (left: boolean): ViewStyle => ({
    width: 44, alignItems: "center", justifyContent: "center",
    [left ? "borderRightWidth" : "borderLeftWidth"]: 1, borderColor: alpha(colors.text, fill.rest),
    transitionProperty: "background-color", transitionDuration: duration.quick,
  });
  return (
    <BaseNumberInput
      testID={props.testID}
      accessibilityLabel={props.accessibilityLabel}
      value={props.value}
      min={props.min}
      max={props.max}
      step={props.step}
      disabled={props.disabled}
      onChange={({ value }) => value != null && props.onChange(value)}
      hoverStyle={{ borderColor: alpha(colors.text, edge.hover) }}
      focusStyle={fieldFocus()}
      style={{
        flexDirection: "row", alignItems: "stretch", height: h, overflow: "hidden",
        borderRadius: corner.field, borderCurve: "continuous", borderWidth: 1, borderColor: alpha(colors.text, edge.rest),
        backgroundColor: colors.field,
        opacity: props.disabled ? DISABLED : 1,
        transitionProperty: "border-color", transitionDuration: duration.quick,
      }}
      inputStyle={{ width: 44, textAlign: "center", fontSize: controlFont, color: colors.text, fontVariant: ["tabular-nums"] }}
      decrementButtonClass={steps}
      incrementButtonClass={steps}
      decrementButtonStyle={stepStyle(true)}
      incrementButtonStyle={stepStyle(false)}
      decrementButton={<View testID={props.testID && `${props.testID}-dec`}><Icon name="minus" size={14} tint={colors.muted} /></View>}
      incrementButton={<View testID={props.testID && `${props.testID}-inc`}><Icon name="plus" size={14} tint={colors.muted} /></View>}
    />
  );
}

/**
 * A one-time code (`nsh/base`'s `OtpInput`): a cell per character in the field's fill and hairline, the cell taking
 * the next one edged in the focus ring while the code has the keys. One native field over the cells brings paste, the
 * keyboard for the code (the number pad for digits, the full one with capitals for `alphanumeric`) and the system's
 * code autofill; `onChange` gets the code typed so far, letters upper-cased.
 */
export function CodeField(props: {
  length: number;
  value: string;
  onChange: (value: string) => void;
  accessibilityLabel: string;
  validationType?: "numeric" | "alphanumeric";
  groups?: number;
  autoFocus?: boolean;
  disabled?: boolean;
  testID?: string;
}) {
  let input: OtpInputRef | undefined;
  if (props.autoFocus) setTimeout(() => input?.focus(), 0); // after mount, as `Input`'s autoFocus
  return (
    <OtpInput
      ref={(r) => (input = r)}
      testID={props.testID}
      length={props.length}
      validationType={props.validationType}
      groups={props.groups ?? 1}
      value={props.value}
      disabled={props.disabled}
      accessibilityLabel={props.accessibilityLabel}
      onChange={({ value }) => props.onChange(value)}
      class="w-full flex-row gap-3"
      groupClass="flex-1 flex-row gap-2"
      cellClass="flex-1 items-center justify-center border border-input focus:border-ring disabled:opacity-45"
      cellStyle={{
        height: 56, borderRadius: corner.field, borderCurve: "continuous", backgroundColor: colors.field,
        color: colors.text, fontSize: 24, fontWeight: "600", fontVariant: ["tabular-nums"],
        transitionProperty: "border-color", transitionDuration: duration.quick,
      }}
      caretClass="w-0.5 h-6 rounded-full bg-foreground"
    />
  );
}
