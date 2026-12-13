import { Data, Schema } from "effect";

// Every way the image-policy tools can refuse to continue. The kinds stay
// distinct because the operator acts on them differently: a fail-open policy
// is a chart regression, a webhook count other than one means the chart shape
// changed, and a failed kubectl/verify means the live cluster no longer
// matches what was applied.
export const ImagePolicyErrorKinds = Schema.Literals([
  "yaml",
  "io",
  "document",
  "fail-open",
  "webhook-count",
  "kubectl",
  "verify",
  "usage",
]);
export type ImagePolicyErrorKind = typeof ImagePolicyErrorKinds.Type;

// Messages are fixed strings chosen here, never raw manifest or cluster data:
// the rendered documents and the live configuration are not secrets, but a
// helper that echoes them makes an accidental log dump far too easy.
export class ImagePolicyError extends Data.TaggedError("ImagePolicyError")<{
  readonly kind: ImagePolicyErrorKind;
  readonly message: string;
}> {}

export const imagePolicyError = (
  kind: ImagePolicyErrorKind,
  message: string
): ImagePolicyError => new ImagePolicyError({ kind, message });
