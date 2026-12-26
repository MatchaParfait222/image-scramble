import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import '../site/seal.js';

const { encrypt, decrypt } = globalThis.Seal;
const bytes = async (blob) => new Uint8Array(await blob.arrayBuffer());

for (const length of [0, 1, 1000, 3 * 1024 * 1024]) {
  test(`强加密逐字节还原 ${length} 字节`, async () => {
    const data = new Uint8Array(randomBytes(length));
    const png = await bytes(await encrypt(data, '照片.heic', 'image/heic', 'password123'));
    assert.ok(png.length < length * 1.02 + 500);
    const out = await decrypt(png, 'password123');
    assert.deepEqual(out.data, data);
    assert.equal(out.name, '照片.heic');
    assert.equal(out.type, 'image/heic');
  });
}

test('密码要求与错误提示', async () => {
  await assert.rejects(encrypt(new Uint8Array(3), 'a', '', 'short'), /8 个字符/);
  const png = await bytes(await encrypt(new Uint8Array(3), 'a', '', 'password123'));
  await assert.rejects(decrypt(png, 'password124'), /密码错误/);
  await assert.rejects(decrypt(png, ''), /请输入密码/);
  assert.equal(await decrypt(new Uint8Array(100), 'x'), null);
});
