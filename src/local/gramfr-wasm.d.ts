declare module "gramfr-wasm" {
  export function check_json(text: string): string;
  export function initSync(input: { module: ArrayBuffer }): void;
}
