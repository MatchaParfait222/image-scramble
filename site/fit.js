// 把图片缩小、压缩到不超过 budget 字节（优先保住尺寸，画质不低于 0.5）
(function (root) {
  'use strict';
  const toBlob = (canvas, type, quality) => new Promise((resolve) => canvas.toBlob(resolve, type, quality));

  async function fit(img, budget) {
    const longest = Math.max(img.naturalWidth, img.naturalHeight) || 512;
    const probe = document.createElement('canvas');
    probe.width = probe.height = 1;
    const webp = await toBlob(probe, 'image/webp');
    const type = webp && webp.type === 'image/webp' ? 'image/webp' : 'image/jpeg'; // Safari 不能生成 WebP
    for (let side = longest; side >= 16; side = Math.floor(side * 0.85)) {
      const scale = side / longest;
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round((img.naturalWidth || 512) * scale));
      canvas.height = Math.max(1, Math.round((img.naturalHeight || 512) * scale));
      const context = canvas.getContext('2d');
      context.fillStyle = '#fff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.imageSmoothingQuality = 'high';
      context.drawImage(img, 0, 0, canvas.width, canvas.height);
      if ((await toBlob(canvas, type, 0.5)).size > budget) continue;
      for (const quality of [0.9, 0.8, 0.65, 0.5]) {
        const blob = await toBlob(canvas, type, quality);
        if (blob.size <= budget) return { blob, width: canvas.width, height: canvas.height };
      }
    }
    throw new Error('这张图压缩不到可容纳的大小');
  }

  root.fit = fit;
})(globalThis);
