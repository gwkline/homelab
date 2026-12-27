import type { ExpiryStatus } from "@homelab/domain/travel-dates";
import type { TravelRejection } from "@homelab/domain/travel-schema";

export const rejectionText: Record<TravelRejection, string> = {
  "already-decided": "That commitment was already decided.",
  "changed-evidence":
    "The evidence changed after this proposal. Reject it and propose again.",
  "conflicting-version": "The trip changed. Review it and try again.",
  duplicate: "That is already recorded.",
  invalid:
    "Check the fields. References are short codes without spaces or slashes.",
  "invalid-time":
    "Enter a departure and return time that exists once in its time zone.",
  "missing-evidence":
    "This proposal has no evidence, so it cannot be accepted.",
  "no-trip": "Set the trip dates first.",
  "out-of-scope": "That record is not part of this trip.",
  "return-before-departure": "The return must be after the departure.",
  "revoked-evidence": "That evidence was revoked.",
};

export const expiryText: Record<ExpiryStatus, string> = {
  "expired-before-departure": "Expires before departure",
  "expires-during-trip": "Expires during the trip",
  "no-expiry": "No expiry recorded",
  "no-trip": "Set trip dates to check expiry",
  "valid-through-return": "Valid through return",
};
