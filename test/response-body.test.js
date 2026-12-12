/** @jest-environment jsdom */

'use strict';

// Exercise the original public constructor and source export, including the
// real signer, parser, task queue and response callback. Only Request is injected.
const originalXMLHttpRequest = global.XMLHttpRequest;
let defaultTransportAttempts = 0;
let unexpectedRequests = 0;
let fixtureRequests = 0;

global.XMLHttpRequest = class RejectUnexpectedXMLHttpRequest {
  constructor() {
    defaultTransportAttempts += 1;
    throw new Error('unexpected default XMLHttpRequest in offline unit test');
  }
};

const COS = require('../index');

const payload = 'unit-test-payload';
const expectedURL = 'https://cos-unit.invalid/object.txt';
const responseHeaders = {
  etag: '"unit-etag"',
  'x-cos-request-id': 'unit-request-id',
  'content-type': 'text/plain',
};

function invokePublicAPI(response, extraParams = {}, apiName = 'putObject') {
  return new Promise((resolve, reject) => {
    let callbackCount = 0;
    const uploadBody = new Blob([payload], { type: 'text/plain' });
    const request = jest.fn((options, callback) => {
      fixtureRequests += 1;
      const expectedMethod = apiName === 'putObject' ? 'PUT' : 'GET';
      if (options.url !== expectedURL || options.method !== expectedMethod) {
        unexpectedRequests += 1;
        reject(new Error(`unexpected fixture request ${options.method} ${options.url}`));
        return { abort: () => reject(new Error('unexpected fixture abort')) };
      }
      if (apiName === 'putObject' && options.body !== uploadBody) {
        reject(new Error('public upload body changed before the injected transport'));
        return { abort: () => reject(new Error('unexpected fixture abort')) };
      }
      try {
        // This is the SDK's supported Request result contract. Catch a real
        // callback exception so every original regression case still runs.
        callback({
          error: null,
          statusCode: 200,
          statusMessage: 'OK',
          headers: responseHeaders,
          ...response,
        });
      } catch (error) {
        reject(error);
      }
      return { abort: () => reject(new Error('unexpected fixture abort')) };
    });
    const cos = new COS({
      SecretId: 'UNIT_SECRET_ID',
      SecretKey: 'UNIT_SECRET_KEY',
      Domain: 'cos-unit.invalid',
      Protocol: 'https:',
      ChunkRetryTimes: 0,
      AutoSwitchHost: false,
      Request: request,
    });
    const params = {
      Bucket: 'unit-1250000000',
      Region: 'ap-guangzhou',
      Key: 'object.txt',
      ...(apiName === 'putObject' ? { Body: uploadBody } : { Method: 'GET' }),
      ...extraParams,
    };
    try {
      cos[apiName](params, (error, data) => {
        callbackCount += 1;
        resolve({ error, data, request, callbackCount });
      });
    } catch (error) {
      reject(error);
    }
  });
}

function expectSuccessfulUpload(result) {
  expect(result.error).toBeNull();
  expect(result.request).toHaveBeenCalledTimes(1);
  expect(result.callbackCount).toBe(1);
  expect(result.data.statusCode).toBe(200);
  expect(result.data.headers).toEqual(responseHeaders);
  expect(result.data.RequestId).toBe('unit-request-id');
  expect(result.data.ETag).toBe('"unit-etag"');
  expect(result.data.Location).toBe('cos-unit.invalid/object.txt');
}

describe('successful upload response body', () => {
  test.each([
    ['plain text', 'uploaded'],
    ['unparseable JSON', '{not valid JSON'],
    ['JSON string scalar', '"uploaded"'],
    ['JSON array', '["uploaded"]'],
    ['whitespace', ' \n '],
  ])('retains the entire %s response with status and headers', async (_name, body) => {
    const result = await invokePublicAPI({ body });
    expectSuccessfulUpload(result);
    expect(result.data.body).toBe(body);
    expect(result.data).not.toHaveProperty('0');
  });

  test.each([
    ['empty string', ''],
    ['absent body', undefined],
    ['null body', null],
  ])('keeps the existing %s response shape', async (_name, body) => {
    const result = await invokePublicAPI({ body });
    expectSuccessfulUpload(result);
    expect(result.data).not.toHaveProperty('body');
  });

  test('keeps valid JSON fields without introducing a body wrapper', async () => {
    const result = await invokePublicAPI({ body: '{"message":"uploaded","values":["a"]}' });
    expectSuccessfulUpload(result);
    expect(result.data.message).toBe('uploaded');
    expect(result.data.values).toEqual(['a']);
    expect(result.data).not.toHaveProperty('body');
  });

  test('keeps the existing valid XML result', async () => {
    const result = await invokePublicAPI({
      body: '<UploadResult><Message>uploaded</Message><Version>1</Version></UploadResult>',
    });
    expectSuccessfulUpload(result);
    expect(result.data.UploadResult).toEqual({ Message: 'uploaded', Version: '1' });
    expect(result.data).not.toHaveProperty('body');
  });

  test('keeps the existing structured callback body', async () => {
    const result = await invokePublicAPI(
      { body: '{"message":"callback accepted"}' },
      { Callback: 'unit-callback-header' }
    );
    expectSuccessfulUpload(result);
    expect(result.data.message).toBe('callback accepted');
    expect(result.data.CallbackBody).toEqual({ message: 'callback accepted' });
    expect(result.data).not.toHaveProperty('body');
    expect(result.request.mock.calls[0][0].headers['x-cos-callback']).toBe('unit-callback-header');
  });

  test('keeps the existing structured return body', async () => {
    const result = await invokePublicAPI(
      { body: '{"message":"return body accepted"}' },
      { ReturnBody: 'unit-return-body-header' }
    );
    expectSuccessfulUpload(result);
    expect(result.data.message).toBe('return body accepted');
    expect(result.data.ReturnBody).toEqual({ message: 'return body accepted' });
    expect(result.data).not.toHaveProperty('body');
    expect(result.request.mock.calls[0][0].headers['x-cos-return-body']).toBe('unit-return-body-header');
  });
});

describe('existing error and raw-body response contracts', () => {
  test('keeps the non-2xx XML error, status and headers', async () => {
    const result = await invokePublicAPI({
      statusCode: 403,
      statusMessage: 'Forbidden',
      body: '<Error><Code>AccessDenied</Code><Message>denied</Message></Error>',
    });
    expect(result.data).toBeUndefined();
    expect(result.request).toHaveBeenCalledTimes(1);
    expect(result.error).toBeInstanceOf(Error);
    expect(result.error.message).toBe('denied');
    expect(result.error.code).toBe('AccessDenied');
    expect(result.error.error).toEqual({ Code: 'AccessDenied', Message: 'denied' });
    expect(result.error.statusCode).toBe(403);
    expect(result.error.headers).toEqual(responseHeaders);
  });

  test('keeps an unparsed non-2xx text error as its original error payload', async () => {
    const result = await invokePublicAPI({ statusCode: 400, statusMessage: 'Bad Request', body: 'denied' });
    expect(result.data).toBeUndefined();
    expect(result.request).toHaveBeenCalledTimes(1);
    expect(result.error).toBeInstanceOf(Error);
    expect(result.error.error).toBe('denied');
    expect(result.error.statusCode).toBe(400);
    expect(result.error.headers).toEqual(responseHeaders);
  });

  test('keeps a Request transport error', async () => {
    const cause = new Error('offline fixture transport failure');
    const result = await invokePublicAPI({ error: cause, statusCode: 0, body: undefined });
    expect(result.data).toBeUndefined();
    expect(result.request).toHaveBeenCalledTimes(1);
    expect(result.error).toBe(cause);
    expect(result.error.message).toBe('offline fixture transport failure');
    expect(result.error.headers).toEqual(responseHeaders);
  });

  test('keeps explicit RawBody passthrough in the public request API', async () => {
    const body = '{not parsed by RawBody';
    const result = await invokePublicAPI({ body }, { RawBody: true }, 'request');
    expect(result.error).toBeNull();
    expect(result.request).toHaveBeenCalledTimes(1);
    expect(result.data.Body).toBe(body);
    expect(result.data.statusCode).toBe(200);
    expect(result.data.headers).toEqual(responseHeaders);
    expect(result.data).not.toHaveProperty('body');
  });

  test('uses the existing public request Body field for a successful fallback string', async () => {
    const result = await invokePublicAPI({ body: 'request response text' }, {}, 'request');
    expect(result.error).toBeNull();
    expect(result.request).toHaveBeenCalledTimes(1);
    expect(result.data.Body).toBe('request response text');
    expect(result.data.statusCode).toBe(200);
    expect(result.data.headers).toEqual(responseHeaders);
    expect(result.data).not.toHaveProperty('body');
  });
});

afterAll(() => {
  global.XMLHttpRequest = originalXMLHttpRequest;
  expect(defaultTransportAttempts).toBe(0);
  expect(unexpectedRequests).toBe(0);
  console.log(
    JSON.stringify({ COSJS_UNIT_BOUNDARY: { fixtureRequests, defaultTransportAttempts, unexpectedRequests } })
  );
});
