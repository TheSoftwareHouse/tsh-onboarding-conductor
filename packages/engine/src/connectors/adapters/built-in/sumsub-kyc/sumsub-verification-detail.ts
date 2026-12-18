import type {
  VerificationDetail,
  VerificationDocument,
  VerificationIdentity,
  VerificationImage,
} from '../../../ports/verification-detail';
import type { SumsubAmlCase, SumsubApplicantInfo, SumsubImageResource } from './sumsub-client';

export type SumsubVerificationDetailInput = Readonly<{
  info: SumsubApplicantInfo;
  resources: readonly SumsubImageResource[];
  amlCase: SumsubAmlCase | undefined;
}>;

const stringOrNull = (value: unknown): string | null => (typeof value === 'string' ? value : null);

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null;

const mapIdentity = (info: SumsubApplicantInfo): VerificationIdentity => ({
  firstName: stringOrNull(info.firstName),
  middleName: stringOrNull(info.middleName),
  lastName: stringOrNull(info.lastName),
  dateOfBirth: stringOrNull(info.dob),
  placeOfBirth: stringOrNull(info.placeOfBirth),
  country: stringOrNull(info.country),
  nationality: stringOrNull(info.nationality),
  gender: stringOrNull(info.gender),
});

/** A document without an `idDocType` cannot be named, so it is left out rather than guessed. */
const mapDocuments = (info: SumsubApplicantInfo): readonly VerificationDocument[] => {
  const idDocs: readonly unknown[] = Array.isArray(info.idDocs) ? info.idDocs : [];

  return idDocs.filter(isRecord).flatMap((doc) =>
    typeof doc.idDocType === 'string'
      ? [
          {
            type: doc.idDocType,
            country: stringOrNull(doc.country),
            number: stringOrNull(doc.number),
            firstName: stringOrNull(doc.firstName),
            lastName: stringOrNull(doc.lastName),
            dateOfBirth: stringOrNull(doc.dob),
            issuedDate: stringOrNull(doc.issuedDate),
            validUntil: stringOrNull(doc.validUntil),
          },
        ]
      : [],
  );
};

const mapImages = (resources: readonly SumsubImageResource[]): readonly VerificationImage[] =>
  resources
    .filter((resource) => resource.deactivated !== true)
    .map((resource) => ({
      imageId: resource.id,
      documentType: stringOrNull(resource.idDocDef?.idDocType),
      documentSide: stringOrNull(resource.idDocDef?.idDocSubType),
      country: stringOrNull(resource.idDocDef?.country),
      fileName: stringOrNull(resource.fileMetadata?.fileName),
      fileType: stringOrNull(resource.fileMetadata?.fileType),
      addedAt: stringOrNull(resource.addedDate),
    }));

/**
 * Maps Sumsub's three answers onto the provider-neutral detail. `amlCase === undefined` is
 * Sumsub's `204` (no case) and reads as no hits.
 */
export const mapSumsubVerificationDetail = ({
  info,
  resources,
  amlCase,
}: SumsubVerificationDetailInput): VerificationDetail => ({
  identity: mapIdentity(info),
  documents: mapDocuments(info),
  images: mapImages(resources),
  screeningHits: (amlCase?.hits ?? []).filter(isRecord),
});
