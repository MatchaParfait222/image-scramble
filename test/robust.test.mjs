import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import '../site/robust.js';

const { layout, encrypt, decrypt, rsEncode, rsCorrect } = globalThis.Robust;

test('Reed-Solomon 纠正最多 32 个错误字节，超出则报告失败', () => {
  for (let round = 0; round < 200; round++) {
    const word = rsEncode(new Uint8Array(randomBytes(191)), 64);
    const damaged = word.slice();
    const positions = new Set();
    while (positions.size < round % 33) positions.add(randomBytes(1)[0] % 255);
    for (const p of positions) damaged[p] ^= 1 + (randomBytes(1)[0] % 255);
    assert.ok(rsCorrect(damaged, 64));
    assert.deepEqual(damaged, word);
  }
  const word = rsEncode(new Uint8Array(randomBytes(191)), 64);
  for (let i = 0; i < 60; i++) word[i * 4] ^= 0x5a;
  assert.equal(rsCorrect(word, 64), false);
});

// 双线性缩放，再加噪声和亮度偏移
function distort(image, scale, noise, shift) {
  const width = Math.round(image.width * scale), height = Math.round(image.height * scale);
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const sx = Math.min(image.width - 1.001, Math.max(0, (x + 0.5) / scale - 0.5));
      const sy = Math.min(image.height - 1.001, Math.max(0, (y + 0.5) / scale - 0.5));
      const fx = sx % 1, fy = sy % 1;
      const at = (dx, dy) => image.data[((Math.floor(sy) + dy) * image.width + Math.floor(sx) + dx) * 4];
      const v = (at(0, 0) * (1 - fx) + at(1, 0) * fx) * (1 - fy) + (at(0, 1) * (1 - fx) + at(1, 1) * fx) * fy;
      data.fill(v + shift + (Math.random() - 0.5) * noise, (y * width + x) * 4, (y * width + x) * 4 + 3);
    }
  }
  return { width, height, data };
}

for (const [strength, scale] of [['normal', 1], ['normal', 0.8], ['high', 1], ['high', 0.45], ['high', 1.3]]) {
  test(`${strength}：缩放到 ${scale} 倍并加噪声后仍能还原`, async () => {
    const plan = layout(800, 600, strength);
    const data = new Uint8Array(randomBytes(plan.capacity));
    const image = await encrypt(data, 'image/webp', 'password123', plan);
    const out = await decrypt(distort(image, scale, 30, 6), 'password123');
    assert.deepEqual(out.data, data);
    assert.equal(out.type, 'image/webp');
  });
}

test('局部涂抹可纠正；密码错误与普通图片有提示', async () => {
  const plan = layout(500, 500, 'normal');
  const data = new Uint8Array(randomBytes(1000));
  const image = await encrypt(data, 'image/png', 'password123', plan);
  await assert.rejects(decrypt(image, 'password124'), /密码错误/);
  image.data.fill(0, image.width * 200 * 4, image.width * 240 * 4);
  assert.deepEqual((await decrypt(image, 'password123')).data, data);
  assert.equal(await decrypt({ width: 640, height: 480, data: new Uint8ClampedArray(640 * 480 * 4) }, 'x'), null);
});

test('各种长宽比都有可用容量', () => {
  for (const [w, h] of [[1, 1], [4000, 3000], [100, 5000], [5000, 100]]) {
    for (const s of ['normal', 'high']) {
      const p = layout(w, h, s);
      assert.ok(p.capacity > 100, `${w}x${h} ${s} ${p.capacity}`);
      console.log(w, h, s, p.cols * p.cell, p.rows * p.cell, p.capacity);
    }
  }
});
