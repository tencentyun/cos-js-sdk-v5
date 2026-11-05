/**
 * @jest-environment jsdom
 *
 * XML 响应解析单测：不依赖网络、不依赖 SecretId/SecretKey。
 * 重点防止回归：列表接口一页 1000 条时，解析器默认的实体展开上限（1000）被突破，
 * 解析抛错后被吞掉返回 {}，导致 getBucket / listObjectVersions 成功但没有 Name、Contents。
 */
const { describe, expect, test } = require('@jest/globals');
const util = require('../src/util');

function listBucketXml(count, keyFn) {
  let contents = '';
  for (let i = 0; i < count; i++) {
    const key = keyFn ? keyFn(i) : `js-sdk/test/file-${i}.txt`;
    contents +=
      `<Contents><Key>${key}</Key><LastModified>2026-01-01T00:00:00.000Z</LastModified>` +
      `<ETag>&quot;d41d8cd98f00b204e9800998ecf8427e&quot;</ETag><Size>1</Size><StorageClass>STANDARD</StorageClass></Contents>`;
  }
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n<ListBucketResult>' +
    '<Name>examplebucket-1250000000</Name><Prefix></Prefix><Marker></Marker><MaxKeys>1000</MaxKeys>' +
    `<IsTruncated>false</IsTruncated>${contents}</ListBucketResult>`
  );
}

describe('util.xml2json / parseResBody', () => {
  test('列表一页 1000 条（每条 ETag 含 &quot;）：不丢数据', () => {
    const json = util.parseResBody(listBucketXml(1000));
    expect(json.ListBucketResult.Name).toBe('examplebucket-1250000000');
    expect(json.ListBucketResult.Contents).toHaveLength(1000);
    expect(json.ListBucketResult.Contents[0].ETag).toBe('"d41d8cd98f00b204e9800998ecf8427e"');
  });

  test('列表 5000 条且 Key 含 &amp;：实体展开次数远超 1000 也能解析并正确解码', () => {
    const json = util.parseResBody(listBucketXml(5000, (i) => `a&amp;b-${i}`));
    const contents = json.ListBucketResult.Contents;
    expect(contents).toHaveLength(5000);
    expect(contents[0].Key).toBe('a&b-0');
    expect(contents[4999].Key).toBe('a&b-4999');
  });

  test('标准实体被正确解码', () => {
    const json = util.parseResBody(
      '<Result><A>&amp;</A><B>&lt;x&gt;</B><C>&quot;q&quot;</C><D>&apos;s&apos;</D></Result>'
    );
    expect(json.Result).toEqual({ A: '&', B: '<x>', C: '"q"', D: "'s'" });
  });

  test('含 DOCTYPE / ENTITY 的内容仍被拒绝（实体膨胀防护不受影响）', () => {
    const lol =
      '<?xml version="1.0"?><!DOCTYPE lolz [<!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;&lol;&lol;&lol;">]>' +
      '<Result><A>&lol2;</A></Result>';
    expect(util.xml2json(lol)).toEqual({});
  });

  test('空串、非字符串、非 XML 文本：不抛错', () => {
    expect(util.xml2json('')).toEqual({});
    expect(util.xml2json(undefined)).toEqual({});
    expect(() => util.parseResBody('\n')).not.toThrow();
  });

  test('保留 \\r：不被解析器规范化成 \\n', () => {
    const json = util.parseResBody('<Result><A>a\rb</A></Result>');
    expect(json.Result.A).toBe('a\rb');
  });
});
