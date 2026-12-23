/** A provider's JSON exactly as the provider answers it: genuinely dynamic, so typed only as an object. */
export type ProviderJson = Readonly<Record<string, unknown>>;

/**
 * A person's verification detail in the provider's own form (Story 4.10). The engine names the
 * three parts and nothing inside them, so a provider's field reaches the integrator unchanged and
 * the engine never decides which of them matter. A common form across providers is Story 6.18.
 */
export type VerificationDetail = Readonly<{
  /** The provider's record of the person: identity fields and documents, as it holds them. */
  applicant: ProviderJson;
  /** The provider's description of each current image; its id is the image route's `:imageId`. */
  images: readonly ProviderJson[];
  /** The provider's screening hits as it holds them. */
  screeningHits: readonly ProviderJson[];
}>;

export type VerificationImageContent = Readonly<{ content: Buffer; mimeType: string }>;
