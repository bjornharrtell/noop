// The root type check (tsconfig.json: src, test) reaches app/hub.ts through test/settings-shown.test.ts, and app/i18n.ts
// imports "nsh", whose types only the client's own toolchain (app/.nsh) provides. The test mocks it; this declares
// just what that path uses.
declare module "nsh" {
  export function signal<T>(value: T): (() => T) & { set(value: T): void; update(f: (value: T) => T): void };
  const rest: any;
  export default rest;
}
