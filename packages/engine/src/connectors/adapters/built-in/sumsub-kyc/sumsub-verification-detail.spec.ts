import { mapSumsubVerificationDetail } from './sumsub-verification-detail';

describe('mapSumsubVerificationDetail', () => {
  it('maps the applicant info onto the identity and its idDocs onto documents', () => {
    const detail = mapSumsubVerificationDetail({
      info: {
        firstName: 'Jan',
        middleName: 'Maria',
        lastName: 'Kowalski',
        dob: '1990-01-01',
        placeOfBirth: 'Warsaw',
        country: 'POL',
        nationality: 'POL',
        gender: 'M',
        idDocs: [
          {
            idDocType: 'ID_CARD',
            country: 'POL',
            number: 'ABC123',
            firstName: 'JAN',
            lastName: 'KOWALSKI',
            dob: '1990-01-01',
            issuedDate: '2020-01-02',
            validUntil: '2030-01-02',
          } as never,
          { country: 'POL' } as never,
        ],
      },
      resources: [],
      amlCase: undefined,
    });

    expect(detail.identity).toEqual({
      firstName: 'Jan',
      middleName: 'Maria',
      lastName: 'Kowalski',
      dateOfBirth: '1990-01-01',
      placeOfBirth: 'Warsaw',
      country: 'POL',
      nationality: 'POL',
      gender: 'M',
    });
    expect(detail.documents).toEqual([
      {
        type: 'ID_CARD',
        country: 'POL',
        number: 'ABC123',
        firstName: 'JAN',
        lastName: 'KOWALSKI',
        dateOfBirth: '1990-01-01',
        issuedDate: '2020-01-02',
        validUntil: '2030-01-02',
      },
    ]);
  });

  it('uses null for every absent identity field and no documents', () => {
    const detail = mapSumsubVerificationDetail({ info: {}, resources: [], amlCase: undefined });

    expect(Object.values(detail.identity).every((value) => value === null)).toBe(true);
    expect(detail.documents).toEqual([]);
  });

  it('maps image resources and drops the deactivated ones', () => {
    const detail = mapSumsubVerificationDetail({
      info: {},
      resources: [
        {
          id: 'image-1',
          idDocDef: { country: 'POL', idDocType: 'ID_CARD', idDocSubType: 'FRONT_SIDE' },
          fileMetadata: { fileName: 'front.jpg', fileType: 'jpeg' },
          addedDate: '2026-12-01 10:00:00',
          deactivated: false,
        },
        { id: 'image-2', idDocDef: { idDocType: 'SELFIE', idDocSubType: null } },
        { id: 'image-3', deactivated: true },
      ],
      amlCase: undefined,
    });

    expect(detail.images).toEqual([
      {
        imageId: 'image-1',
        documentType: 'ID_CARD',
        documentSide: 'FRONT_SIDE',
        country: 'POL',
        fileName: 'front.jpg',
        fileType: 'jpeg',
        addedAt: '2026-12-01 10:00:00',
      },
      {
        imageId: 'image-2',
        documentType: 'SELFIE',
        documentSide: null,
        country: null,
        fileName: null,
        fileType: null,
        addedAt: null,
      },
    ]);
  });

  it('answers no screening hits for a 204 AML case and keeps the object hits otherwise', () => {
    expect(
      mapSumsubVerificationDetail({ info: {}, resources: [], amlCase: undefined }).screeningHits,
    ).toEqual([]);
    expect(
      mapSumsubVerificationDetail({
        info: {},
        resources: [],
        amlCase: { hits: [{ matchStatus: 'potential' }, 'junk', null] },
      }).screeningHits,
    ).toEqual([{ matchStatus: 'potential' }]);
  });
});
