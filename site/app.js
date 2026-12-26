(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const MAX_PIXELS = 16000000; // 手机浏览器的画布上限附近
  let url = null;

  function status(message, isError) {
    $('status').textContent = message;
    $('status').classList.toggle('error', !!isError);
  }

  function clear() {
    $('preview').hidden = true;
    $('save').hidden = true;
    if (url) URL.revokeObjectURL(url);
    url = null;
    status('');
  }

  // 读取像素；limit 为 true 时把超大图缩小（还原时绝不能缩放）
  async function read(file, limit) {
    const source = URL.createObjectURL(file);
    const img = new Image();
    try {
      img.src = source;
      await img.decode();
    } catch {
      throw new Error('浏览器打不开这张图片');
    } finally {
      URL.revokeObjectURL(source);
    }
    const scale = limit ? Math.min(1, Math.sqrt(MAX_PIXELS / (img.naturalWidth * img.naturalHeight))) : 1;
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.floor(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.floor(img.naturalHeight * scale));
    const context = canvas.getContext('2d', { willReadFrequently: true });
    context.fillStyle = '#fff'; // 透明部分铺白
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(img, 0, 0, canvas.width, canvas.height);
    return context.getImageData(0, 0, canvas.width, canvas.height);
  }

  async function run(mode) {
    const file = $('file').files[0];
    clear();
    if (!file) return status('请先选择一张图片', true);
    $('scramble').disabled = $('restore').disabled = true;
    status('处理中…');
    try {
      const restoring = mode === 'restore';
      const out = await Scramble[mode](await read(file, !restoring), $('pass').value);
      const canvas = document.createElement('canvas');
      canvas.width = out.width;
      canvas.height = out.height;
      canvas.getContext('2d').putImageData(new ImageData(out.data, out.width, out.height), 0, 0);
      const type = $('png').checked ? 'image/png' : 'image/jpeg';
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, type, 0.95));
      if (!blob) throw new Error('图片太大，导出失败');
      url = URL.createObjectURL(blob);
      $('preview').src = $('save').href = url;
      // 文件名不带原名，避免泄露内容
      $('save').download = `${restoring ? 'restored' : 'img'}-${Date.now()}.${type === 'image/png' ? 'png' : 'jpg'}`;
      $('preview').hidden = $('save').hidden = false;
      status(restoring ? '还原完成' : '打乱完成，请保存图片');
    } catch (error) {
      status(error.message, true);
    } finally {
      $('scramble').disabled = $('restore').disabled = false;
    }
  }

  $('file').addEventListener('change', clear);
  $('scramble').addEventListener('click', () => run('scramble'));
  $('restore').addEventListener('click', () => run('restore'));
})();
