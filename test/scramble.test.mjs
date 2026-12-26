import test from 'node:test';
import assert from 'node:assert/strict';
import '../site/scramble.js';

const { scramble, restore } = globalThis.Scramble;

function image(width, height) {
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) data.set([x * 7, y * 5, x + y], (y * width + x) * 4);
  }
  return { width, height, data };
}

for (const [width, height] of [[1, 1], [37, 53], [320, 200], [1001, 705], [10, 900]]) {
  test(`像素级还原 ${width}×${height}`, async () => {
    const original = image(width, height);
    const out = await restore(await scramble(original, '密码'), '密码');
    assert.equal(out.width, width);
    assert.equal(out.height, height);
    assert.deepEqual(out.data, original.data);
  });
}

test('打乱结果每次不同；密码错误和普通图片有提示', async () => {
  const original = image(320, 200);
  const a = await scramble(original, 'x');
  assert.notDeepEqual(a.data, (await scramble(original, 'x')).data);
  await assert.rejects(restore(a, 'y'), /密码错误/);
  await assert.rejects(restore(original, ''), /认不出/);
});
