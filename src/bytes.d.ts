// Uint8Array's base64 and hex methods. The Workers runtime and current
// browsers have them; the ES2024 library this project compiles against does not.

type Base64Options = { alphabet?: "base64" | "base64url"; omitPadding?: boolean };

interface Uint8Array {
  toBase64(options?: Base64Options): string;
  toHex(): string;
}

interface Uint8ArrayConstructor {
  fromBase64(text: string, options?: Base64Options): Uint8Array<ArrayBuffer>;
}
