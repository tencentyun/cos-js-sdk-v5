/**
 * @jest-environment jsdom
 *
 * 主备域名切换纯逻辑单测（与 cos-nodejs-sdk-v5 的 getRetryInfo 语义对齐）
 * 只覆盖 base.js 里的 getRequestHostType / getBackupHost / isCopyApi / allowRetry，
 * 不依赖网络、不依赖 SecretId/SecretKey。
 * 浏览器与 node 的差异：网络错误信号是 XHR 语义（message === 'timeout' / 'CORS blocked or network error'），
 * 而不是 ECONNRESET。
 */
const { describe, expect, test } = require('@jest/globals');
const { allowRetry, getRequestHostType, getBackupHost, isCopyApi } = require('../src/base').__internals__;

function makeSelf(overrides) {
  return {
    options: Object.assign({ AutoSwitchHost: true, CorrectClockSkew: true, SystemClockOffset: 0 }, overrides || {}),
  };
}

const cosUrl = 'https://examplebucket-1250000000.cos.ap-guangzhou.myqcloud.com/key';
const ciUrl = 'https://ci.ap-beijing.myqcloud.com/key';
const clientAuth = { SignFrom: 'client' };

function retryInfo(err, opts, selfOpts) {
  return allowRetry.call(makeSelf(selfOpts), err, Object.assign({ authData: clientAuth, tryTimes: 1 }, opts));
}

describe('getRequestHostType / getBackupHost', () => {
  test('域名类型识别', () => {
    expect(getRequestHostType(cosUrl)).toBe('COS_DEFAULT_HOST');
    expect(getRequestHostType('https://b-125.cos.accelerate.myqcloud.com/k')).toBe('COS_ACCELERATE_HOST');
    expect(getRequestHostType('https://b-125.ci.ap-beijing.myqcloud.com/k')).toBe('CI_DEFAULT_HOST');
    expect(getRequestHostType(ciUrl)).toBe('CI_DEFAULT_HOST');
    expect(getRequestHostType('https://cdn.example.com/k')).toBe('OTHER_HOST');
    expect(getRequestHostType('')).toBe('');
  });

  test('备用域名：COS -> tencentcos.cn，CI -> tencentci.cn', () => {
    expect(getBackupHost(cosUrl)).toBe('https://examplebucket-1250000000.cos.ap-guangzhou.tencentcos.cn/key');
    expect(getBackupHost(ciUrl)).toBe('https://ci.ap-beijing.tencentci.cn/key');
  });
});

describe('isCopyApi', () => {
  const scope = (a, b) => [{ action: a }, { action: b }];
  test('PUT + GetObject/PutObject（顺序无关）', () => {
    expect(isCopyApi({ method: 'PUT', Scope: scope('name/cos:GetObject', 'name/cos:PutObject') })).toBe(true);
    expect(isCopyApi({ method: 'PUT', Scope: scope('name/cos:PutObject', 'name/cos:GetObject') })).toBe(true);
  });
  test('其他情况不是 copy 接口', () => {
    expect(isCopyApi({ method: 'GET', Scope: scope('name/cos:GetObject', 'name/cos:PutObject') })).toBe(false);
    expect(isCopyApi({ method: 'PUT' })).toBe(false);
    expect(isCopyApi({ method: 'PUT', Scope: [{ action: 'name/cos:PutObject' }] })).toBe(false);
    expect(isCopyApi(null)).toBe(false);
  });
});

describe('allowRetry - 重试与切换备用域名', () => {
  test('5xx：重试；仅第 3 次满足条件才切备用域名', () => {
    const err = { statusCode: 500, url: cosUrl, headers: {} };
    expect(retryInfo(err, { tryTimes: 1 })).toEqual({ canRetry: true, switchHost: false });
    expect(retryInfo(err, { tryTimes: 2 })).toEqual({ canRetry: true, switchHost: false });
    expect(retryInfo(err, { tryTimes: 3 })).toEqual({ canRetry: true, switchHost: true });
  });

  test('5xx 带 requestId：说明到达服务端，不切备用域名', () => {
    const err = { statusCode: 500, url: cosUrl, headers: { 'x-cos-request-id': 'abc' } };
    expect(retryInfo(err, { tryTimes: 3 })).toEqual({ canRetry: true, switchHost: false });
  });

  test('CI 域名读 x-ci-request-id，不读 x-cos-request-id', () => {
    const withCos = { statusCode: 500, url: ciUrl, headers: { 'x-cos-request-id': 'abc' } };
    const withCi = { statusCode: 500, url: ciUrl, headers: { 'x-ci-request-id': 'abc' } };
    expect(retryInfo(withCos, { tryTimes: 3 }).switchHost).toBe(true);
    expect(retryInfo(withCi, { tryTimes: 3 }).switchHost).toBe(false);
  });

  test('requestId 头大小写不敏感（浏览器场景）', () => {
    const err = { statusCode: 500, url: cosUrl, headers: { 'X-COS-Request-Id': 'abc' } };
    expect(retryInfo(err, { tryTimes: 3 }).switchHost).toBe(false);
  });

  test('4xx：不重试不切换', () => {
    expect(retryInfo({ statusCode: 403, url: cosUrl, headers: {} })).toEqual({ canRetry: false, switchHost: false });
  });

  test('3xx：301/302/307 满足切换条件时重试并立即切换；308 与带 requestId 的不重试', () => {
    [301, 302, 307].forEach((code) => {
      expect(retryInfo({ statusCode: code, url: cosUrl, headers: {} }, { tryTimes: 1 })).toEqual({
        canRetry: true,
        switchHost: true,
      });
    });
    expect(retryInfo({ statusCode: 308, url: cosUrl, headers: {} }).canRetry).toBe(false);
    expect(retryInfo({ statusCode: 301, url: cosUrl, headers: { 'x-cos-request-id': 'a' } }).canRetry).toBe(false);
  });

  test('timeout / CORS blocked or network error / 无 statusCode：重试；仅第 3 次切换', () => {
    ['timeout', 'CORS blocked or network error', 'whatever'].forEach((message) => {
      const err = { message, url: cosUrl };
      expect(retryInfo(err, { tryTimes: 1 })).toEqual({ canRetry: true, switchHost: false });
      expect(retryInfo(err, { tryTimes: 3 })).toEqual({ canRetry: true, switchHost: true });
    });
  });

  test('不满足切换前置条件：只重试不切换', () => {
    const err = { message: 'timeout', url: cosUrl };
    // 开关关闭
    expect(retryInfo(err, { tryTimes: 3 }, { AutoSwitchHost: false })).toEqual({ canRetry: true, switchHost: false });
    // 服务端计算签名
    expect(retryInfo(err, { tryTimes: 3, authData: { SignFrom: 'server' } }).switchHost).toBe(false);
    // 加速域名 / 自定义域名
    expect(retryInfo({ message: 'timeout', url: 'https://b-1.cos.accelerate.myqcloud.com/k' }, { tryTimes: 3 }).switchHost).toBe(false);
    expect(retryInfo({ message: 'timeout', url: 'https://cdn.example.com/k' }, { tryTimes: 3 }).switchHost).toBe(false);
    // 已经是备用域名
    expect(retryInfo({ message: 'timeout', url: getBackupHost(cosUrl) }, { tryTimes: 3 }).switchHost).toBe(false);
  });

  test('copy 接口假 2xx（InternalError/SlowDown/ServiceUnavailable）：重试但不切换', () => {
    const params = {
      method: 'PUT',
      Scope: [{ action: 'name/cos:GetObject' }, { action: 'name/cos:PutObject' }],
    };
    ['InternalError', 'SlowDown', 'ServiceUnavailable'].forEach((code) => {
      const err = { statusCode: 200, code, url: cosUrl, headers: {} };
      expect(retryInfo(err, { tryTimes: 3, params })).toEqual({ canRetry: true, switchHost: false });
    });
    // 非 copy 接口的 2xx 错误不重试
    expect(retryInfo({ statusCode: 200, code: 'InternalError', url: cosUrl }, { params: { method: 'PUT' } }).canRetry).toBe(false);
    // copy 接口但错误码不在白名单
    expect(retryInfo({ statusCode: 200, code: 'NoSuchKey', url: cosUrl }, { params }).canRetry).toBe(false);
  });

  test('RequestTimeTooSkewed 且偏差 >= 30s：校准时间并重试，不切换', () => {
    const self = makeSelf();
    const err = {
      statusCode: 403,
      url: cosUrl,
      headers: { date: new Date(Date.now() + 60 * 1000).toUTCString() },
      error: { Code: 'RequestTimeTooSkewed', Message: 'skewed' },
    };
    const result = allowRetry.call(self, err, { authData: clientAuth, tryTimes: 1 });
    expect(result).toEqual({ canRetry: true, switchHost: false });
    expect(self.options.SystemClockOffset).not.toBe(0);
  });

  test('无 err：不重试', () => {
    expect(retryInfo(null)).toEqual({ canRetry: false, switchHost: false });
  });
});
