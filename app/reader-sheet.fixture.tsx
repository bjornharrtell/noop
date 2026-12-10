import { mount, signal, Text, View, windowSize } from "nsh";
import { Button } from "./ui";
import { ReaderSheet } from "./ui/reader-sheet";

function App() {
  // as in the app, the sheet is open while a report is picked, and picking another one keeps it open
  const doc = signal<{ name: string } | null>(null);
  const open = { set: (v: boolean) => doc.set(v ? { name: "First" } : null) };
  const expanded = signal(false);
  const width = signal(420);
  const measured = signal(0);
  return <View style={{ flex: 1 }}>
    <Button label="Open report" onPress={() => open.set(true)} />
    <Button label="Switch report" onPress={() => doc.set({ name: doc()?.name === "First" ? "Second" : "First" })} />
    <ReaderSheet open={!!doc()} availableWidth={windowSize().width - 240} insetLeft={240}
      width={width()} expanded={expanded()} onResize={width.set} onClose={() => open.set(false)}>
      <View style={{ flex: 1 }} onLayout={(e) => measured.set(Math.round(e.bounds.size.width))}>
        <Text>{`Report: ${doc()?.name ?? ""}`}</Text>
        <Text>{`Width: ${measured()}`}</Text>
        <Text>{`Saved: ${Math.round(width())}`}</Text>
        <Button label="Toggle maximize" onPress={() => expanded.set(!expanded())} />
        <Button label="Close report" onPress={() => open.set(false)} />
      </View>
    </ReaderSheet>
  </View>;
}
mount(App);
