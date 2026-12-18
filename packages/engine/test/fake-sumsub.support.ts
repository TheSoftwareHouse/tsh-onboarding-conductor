import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

/** The fixture applicant every route answers for. */
export const FAKE_SUMSUB_APPLICANT_ID = '65f0c0ffee0000000000a001';
export const FAKE_SUMSUB_IMAGE_ID = '1234567890';
export const FAKE_SUMSUB_LAST_NAME = 'Kowalczyk-Fixture';
export const FAKE_SUMSUB_DOCUMENT_NUMBER = 'ZZ9990001';
export const FAKE_SUMSUB_SCREENING_HIT_NAME = 'Fixture Screening Hit';

/** A 1x1 PNG, the bytes the image route answers with. */
export const FAKE_SUMSUB_IMAGE_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAwS2OUAAAAABJRU5ErkJggg==',
  'base64',
);

const DOWN_PATH = '/__fake/down';
const UP_PATH = '/__fake/up';
const HTTP_OK = 200;
const HTTP_INTERNAL_SERVER_ERROR = 500;
const HTTP_NOT_FOUND = 404;
const APPLICANT_ROUTE = /^\/resources\/applicants\/([^/]+)\/(one|metadata\/resources)$/;
const IMAGE_ROUTE = /^\/resources\/applicants\/([^/]+)\/resources\/([^/]+)$/;
const AML_ROUTE = /^\/resources\/api\/applicants\/([^/]+)\/amlCase$/;

const APPLICANT_ONE = {
  id: FAKE_SUMSUB_APPLICANT_ID,
  info: {
    firstName: 'Zofia',
    lastName: FAKE_SUMSUB_LAST_NAME,
    dob: '1990-04-12',
    country: 'POL',
    nationality: 'POL',
    gender: 'F',
    idDocs: [
      {
        idDocType: 'PASSPORT',
        country: 'POL',
        number: FAKE_SUMSUB_DOCUMENT_NUMBER,
        firstName: 'Zofia',
        lastName: FAKE_SUMSUB_LAST_NAME,
        dob: '1990-04-12',
        issuedDate: '2022-01-10',
        validUntil: '2032-01-09',
      },
    ],
  },
};

const IMAGE_RESOURCES = {
  items: [
    {
      id: FAKE_SUMSUB_IMAGE_ID,
      idDocDef: { idDocType: 'PASSPORT', idDocSubType: 'FRONT_SIDE', country: 'POL' },
      fileMetadata: { fileName: 'passport-front.png', fileType: 'png' },
      addedDate: '2026-12-01 09:30:00',
      deactivated: false,
    },
  ],
};

const AML_CASE = { hits: [{ name: FAKE_SUMSUB_SCREENING_HIT_NAME, listType: 'PEP' }] };

export type FakeSumsubServer = {
  readonly server: Server;
  /** Origin the engine's `SUMSUB_BASE_URL` points at. */
  readonly url: string;
  /** `METHOD path` of every request the fake answered, oldest first. */
  readonly requests: string[];
  /** While down, every Sumsub route answers `500`. */
  setDown(down: boolean): void;
  close(): Promise<void>;
};

const sendJson = (response: ServerResponse, status: number, body: unknown): void => {
  response.statusCode = status;
  response.setHeader('Content-Type', 'application/json');
  response.end(JSON.stringify(body));
};

/**
 * A local stand-in for the Sumsub reads of the verification detail, answering from fixed
 * fixtures. `POST /__fake/down` and `POST /__fake/up` switch it to answering `500` and back.
 * Port `0` takes a free one; read it from `url`.
 */
export function startFakeSumsubServer(options: {
  host: string;
  port: number;
}): Promise<FakeSumsubServer> {
  let down = false;
  const requests: string[] = [];

  const handle = (incoming: IncomingMessage, response: ServerResponse): void => {
    incoming.resume();
    incoming.on('end', () => {
      const method = incoming.method ?? 'GET';
      const path = (incoming.url ?? '').split('?')[0];

      if (method === 'POST' && (path === DOWN_PATH || path === UP_PATH)) {
        down = path === DOWN_PATH;
        sendJson(response, HTTP_OK, { down });
        return;
      }

      requests.push(`${method} ${path}`);

      if (down) {
        sendJson(response, HTTP_INTERNAL_SERVER_ERROR, { description: 'fake Sumsub is down' });
        return;
      }

      const applicantRoute = APPLICANT_ROUTE.exec(path);
      const imageRoute = IMAGE_ROUTE.exec(path);
      const amlRoute = AML_ROUTE.exec(path);

      if (applicantRoute?.[1] === FAKE_SUMSUB_APPLICANT_ID) {
        sendJson(response, HTTP_OK, applicantRoute[2] === 'one' ? APPLICANT_ONE : IMAGE_RESOURCES);
      } else if (
        imageRoute?.[1] === FAKE_SUMSUB_APPLICANT_ID &&
        imageRoute[2] === FAKE_SUMSUB_IMAGE_ID
      ) {
        response.statusCode = HTTP_OK;
        response.setHeader('Content-Type', 'image/png');
        response.end(FAKE_SUMSUB_IMAGE_BYTES);
      } else if (amlRoute?.[1] === FAKE_SUMSUB_APPLICANT_ID) {
        sendJson(response, HTTP_OK, AML_CASE);
      } else {
        sendJson(response, HTTP_NOT_FOUND, { description: 'not found' });
      }
    });
  };

  return new Promise((resolve, reject) => {
    const server = createServer(handle);

    server.once('error', reject);
    server.listen(options.port, options.host, () => {
      const { port } = server.address() as AddressInfo;

      resolve({
        server,
        url: `http://${options.host}:${port}`,
        requests,
        setDown: (value) => {
          down = value;
        },
        close: () =>
          new Promise<void>((done, fail) => {
            server.closeAllConnections();
            server.close((error) => (error ? fail(error) : done()));
          }),
      });
    });
  });
}
