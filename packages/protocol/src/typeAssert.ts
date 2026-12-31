/**
 * Compile-time-only type-parity helpers. Nothing here has a runtime
 * representation — every export is a type, and every use site is a `type`
 * declaration that either typechecks or doesn't. This IS the "compile-time
 * assertion that z.infer<Schema> is assignable to the engine's type and
 * vice versa" the plan calls for: a `tsc` pass over this package is the
 * parity test, no test-runner assertion required (though the round-trip
 * fixtures in `__tests__/` additionally exercise the schemas at runtime).
 *
 * `packages/content/src/schema.ts` gets the same guarantee for free by
 * annotating each schema `z.ZodType<EngineType>` directly (that alone
 * forces `z.infer<typeof Schema>` to equal `EngineType` exactly, since
 * `z.ZodType<Output>` defaults its `Input` type parameter to `Output`
 * too). Every schema in this package carries that same annotation for
 * the same reason — these `Assert*` helpers exist in addition, not
 * instead, purely to make the two-way check explicit and visible at each
 * schema's declaration site, per the plan's literal wording.
 */

/** `true` iff `A` is assignable to `B`, else `false` — a type-level mirror
 * of `extends`, but usable as a value so `Expect<...>` below can require
 * it. */
export type AssignableTo<A, B> = A extends B ? true : false;

/** `true` iff `A` and `B` are assignable to each other in both directions
 * ("mutually assignable" — the plan's exact phrase). Two independent
 * `extends` checks, not a single structural-equality trick, so the two
 * failure modes (schema too loose vs. schema too strict) stay
 * distinguishable in a failing diagnostic. */
export type MutuallyAssignable<A, B> =
  AssignableTo<A, B> extends true
    ? AssignableTo<B, A> extends true
      ? true
      : false
    : false;

/** Forces its type argument to be the literal `true`. Assigning anything
 * else is a compile error — the standard "type-level assertion" pattern.
 * Never constructed; only ever appears as `type _x = Expect<...>`. */
export type Expect<T extends true> = T;
