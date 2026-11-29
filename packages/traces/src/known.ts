import type { GapReason } from './vocab.js';

/**
 * A figure that may be missing. A figure that a source did not give is a gap with a reason, and never a zero, an empty text, or a guess. A reader asks `isKnown` before it uses `value`.
 */
export type Known<T> = { readonly known: true; readonly value: T } | { readonly known: false; readonly gap: GapReason };

/** A figure that the source gave. The result is frozen. */
export const known = <T>(value: T): Known<T> => Object.freeze({ known: true as const, value });

/** A figure that the source did not give, with the reason. The result is frozen. */
export const gap = (reason: GapReason): Known<never> => Object.freeze({ known: false as const, gap: reason });

/** True when the figure is known. */
export const isKnown = <T>(figure: Known<T>): figure is { readonly known: true; readonly value: T } => figure.known;
