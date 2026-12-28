// The root type check (backend/tsconfig.json: src, test) reaches src/state/hub.ts through backend/test/settings-shown.spec.ts, and src/state/i18n.ts
// imports "nsh", whose types only the client's own toolchain (app/.nsh) provides. The test mocks it; this declares
// just what that path uses.
declare module "nsh" {
  export function signal<T>(value: T): (() => T) & { set(value: T): void; update(f: (value: T) => T): void };
  const rest: any;
  export default rest;
}
