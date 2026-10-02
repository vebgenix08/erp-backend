declare module "node:test" {
  interface TestContext {
    name: string;
  }
  export default function test(
    name: string,
    fn: (context: TestContext) => void | Promise<void>,
  ): void;
}
declare module "node:assert/strict" {
  const assert: {
    equal(actual: unknown, expected: unknown): void;
    rejects(fn: () => Promise<unknown>, matcher?: RegExp | { message?: RegExp }): Promise<void>;
    ok(value: unknown): asserts value;
    deepEqual(actual: unknown, expected: unknown): void;
  };
  export default assert;
}
declare module "node:crypto" {
  export function createHmac(
    algorithm: string,
    key: string,
  ): { update(value: string): { digest(encoding: "hex"): string } };
  export function timingSafeEqual(left: Uint8Array, right: Uint8Array): boolean;
}
