import test from 'node:test';
import assert from 'node:assert/strict';
import '../site/scramble.js';

const { scramble, restore, resize } = globalThis.Scramble;

function image(width, height) {
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) data.set([x / 4, y / 4, (x + y) / 8], (y * width + x) * 4);
  }
  return { width, height, data };
}
const error = (a, b) => a.data.reduce((sum, v, i) => sum + Math.abs(v - b.data[i]), 0) / a.data.length;

for (const [width, height] of [[960, 720], [1001, 705], [1920, 1080]]) {
  test(`无压缩时像素级还原 ${width}×${height}`, async () => {
    const original = image(width, height);
    assert.deepEqual((await restore(await scramble(original, '密码'), '密码')).data, original.data);
  });
}

for (const [width, height] of [[1, 1], [37, 53], [10, 900], [5000, 300]]) {
  test(`特殊尺寸可还原 ${width}×${height}`, async () => {
    const out = await restore(await scramble(image(width, height), ''), '');
    assert.ok(out.width >= Math.min(width, 2048) && out.height >= 1);
  });
}

for (const scale of [0.4, 0.6, 0.83, 1.5]) {
  test(`整体缩放到 ${scale} 倍后仍能还原`, async () => {
    const original = image(1280, 960);
    const mixed = await scramble(original, 'x');
    const scaled = resize(mixed, Math.round(mixed.width * scale), Math.round(mixed.height * scale));
    const out = await restore(scaled, 'x');
    assert.ok(error(out, original) < 4, String(error(out, original)));
  });
}

test('打乱结果每次不同；密码错误和普通图片有提示', async () => {
  const original = image(960, 600);
  const a = await scramble(original, 'x');
  assert.notDeepEqual(a.data, (await scramble(original, 'x')).data);
  await assert.rejects(restore(a, 'y'), /密码错误/);
  await assert.rejects(restore(original, ''), /认不出/);
});
