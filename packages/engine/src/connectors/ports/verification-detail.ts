export type VerificationIdentity = Readonly<{
  firstName: string | null;
  middleName: string | null;
  lastName: string | null;
  dateOfBirth: string | null;
  placeOfBirth: string | null;
  country: string | null;
  nationality: string | null;
  gender: string | null;
}>;

export type VerificationDocument = Readonly<{
  type: string;
  country: string | null;
  number: string | null;
  firstName: string | null;
  lastName: string | null;
  dateOfBirth: string | null;
  issuedDate: string | null;
  validUntil: string | null;
}>;

export type VerificationImage = Readonly<{
  imageId: string;
  documentType: string | null;
  documentSide: string | null;
  country: string | null;
  fileName: string | null;
  fileType: string | null;
  addedAt: string | null;
}>;

export type VerificationDetail = Readonly<{
  identity: VerificationIdentity;
  documents: readonly VerificationDocument[];
  images: readonly VerificationImage[];
  /** The provider's screening hits as it holds them: genuinely provider-shaped JSON. */
  screeningHits: readonly Readonly<Record<string, unknown>>[];
}>;

export type VerificationImageContent = Readonly<{ content: Buffer; mimeType: string }>;
