import type { Money, PriceObservation } from "./types.ts";

export const priceSignal = (
  target: Money,
  observations: readonly PriceObservation[]
) => {
  let crossing: number | undefined;
  for (const [index, observation] of observations.entries()) {
    if (observation.price.currency === target.currency) {
      crossing =
        observation.price.amountMinor <= target.amountMinor
          ? (crossing ?? index)
          : undefined;
    }
  }
  const latest = observations.at(-1);
  return {
    crossing,
    latest,
    mismatch: latest !== undefined && latest.price.currency !== target.currency,
  };
};
