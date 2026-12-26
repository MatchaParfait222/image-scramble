// 把图片切成小块，随机换位、旋转、翻转、反色、调换颜色通道。
// 输出图的前几行是黑白方块组成的文件头（原始尺寸、随机数、密码校验），
// 黑白大方块经得起 JPEG 再压缩。图像数据按 {data, width, height} 处理。
(function (root) {
  'use strict';
  const MAGIC = 0xa5c3;
  const HEADER_BITS = 16 + 16 + 16 + 32 + 16 + 16; // 标记、宽、高、随机数、密码校验、校验和
  const BLOCKS = [16, 8];
  const PERMS = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];

  const blank = (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4).fill(255) });

  // 由密码和随机数派生：密码校验值 + 任意多的伪随机数
  async function derive(password, nonce, count) {
    const enc = new TextEncoder();
    const base = await crypto.subtle.importKey('raw', enc.encode(password.normalize('NFC')), 'PBKDF2', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', iterations: 200000,
      salt: enc.encode('image-scramble:' + nonce) }, base, 272);
    const key = await crypto.subtle.importKey('raw', bits.slice(0, 32), 'AES-CTR', false, ['encrypt']);
    const stream = await crypto.subtle.encrypt({ name: 'AES-CTR', counter: new Uint8Array(16), length: 64 },
      key, new Uint8Array(count * 4));
    return { check: new DataView(bits).getUint16(32), random: new Uint32Array(stream) };
  }

  // 每个源块对应的目标位置和变换方式
  function plan(random, n) {
    const order = Array.from({ length: n }, (_, i) => i);
    for (let i = n - 1; i > 0; i--) {
      const j = random[i] % (i + 1);
      [order[i], order[j]] = [order[j], order[i]];
    }
    return { order, ops: Array.from({ length: n }, (_, i) => random[n + i] % 96) }; // 8 种朝向 × 2 反色 × 6 通道
  }

  // 把 src 第 from 块按 op 变换后放到 dst 第 to 块；reverse 时做逆操作
  function move(src, dst, size, from, to, op, reverse) {
    const orient = op % 8, invert = (op >> 3) & 1, perm = PERMS[Math.floor(op / 16)];
    const fx = (from % (src.width / size)) * size, fy = Math.floor(from / (src.width / size)) * size;
    const tx = (to % (dst.width / size)) * size, ty = Math.floor(to / (dst.width / size)) * size;
    const last = size - 1;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        let u = orient & 4 ? y : x, v = orient & 4 ? x : y;
        if (orient & 1) u = last - u;
        if (orient & 2) v = last - v;
        // (x, y) 是原块坐标，(u, v) 是打乱后坐标
        const sx = reverse ? u : x, sy = reverse ? v : y;
        const dx = reverse ? x : u, dy = reverse ? y : v;
        const s = ((fy + sy) * src.width + fx + sx) * 4;
        const d = ((ty + dy) * dst.width + tx + dx) * 4;
        for (let c = 0; c < 3; c++) {
          const value = src.data[s + (reverse ? c : perm[c])];
          dst.data[d + (reverse ? perm[c] : c)] = invert ? 255 - value : value;
        }
      }
    }
  }

  const checksum = (fields) => fields.reduce((sum, v) => (Math.imul(sum, 31) + v) & 0xffff, 7);
  const headerRows = (cols) => Math.ceil(HEADER_BITS / cols);

  async function scramble(image, password) {
    const size = Math.max(image.width, image.height) > 640 ? 16 : 8;
    // 至少 8 列，避免极窄的图片文件头占太多行
    const cols = Math.max(8, Math.ceil(image.width / size)), rows = Math.ceil(image.height / size);
    // 补齐到整块：超出部分重复边缘像素
    const padded = blank(cols * size, rows * size);
    for (let y = 0; y < padded.height; y++) {
      for (let x = 0; x < padded.width; x++) {
        const s = (Math.min(y, image.height - 1) * image.width + Math.min(x, image.width - 1)) * 4;
        padded.data.set(image.data.subarray(s, s + 3), (y * padded.width + x) * 4);
      }
    }
    const nonce = crypto.getRandomValues(new Uint32Array(1))[0];
    const { check, random } = await derive(password, nonce, cols * rows * 2);
    const top = headerRows(cols);
    const out = blank(padded.width, (rows + top) * size);
    const { order, ops } = plan(random, cols * rows);
    order.forEach((to, from) => move(padded, out, size, from, to + top * cols, ops[from], false));

    const fields = [MAGIC, image.width, image.height, nonce >>> 16, nonce & 0xffff, check];
    fields.push(checksum(fields));
    const bits = fields.flatMap((v) => Array.from({ length: 16 }, (_, i) => (v >> (15 - i)) & 1));
    for (let i = 0; i < top * cols; i++) {
      // 多出来的格子随机填黑白
      const bit = i < bits.length ? bits[i] : random[i] & 1;
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          const at = ((Math.floor(i / cols) * size + y) * out.width + (i % cols) * size + x) * 4;
          out.data.fill(bit ? 255 : 0, at, at + 3);
        }
      }
    }
    return out;
  }

  function readHeader(image) {
    for (const size of BLOCKS) {
      if (image.width % size || image.height % size) continue;
      const cols = image.width / size, top = headerRows(cols), rows = image.height / size - top;
      if (cols < 8 || rows < 1) continue;
      const fields = Array.from({ length: HEADER_BITS / 16 }, (_, f) => {
        let value = 0;
        for (let b = 0; b < 16; b++) {
          const i = f * 16 + b;
          const x = (i % cols) * size + size / 2, y = Math.floor(i / cols) * size + size / 2;
          value = (value << 1) | (image.data[(y * image.width + x) * 4 + 1] > 127 ? 1 : 0);
        }
        return value;
      });
      const [magic, width, height, high, low, check, sum] = fields;
      if (magic !== MAGIC || sum !== checksum(fields.slice(0, 6))) continue;
      if (Math.max(8, Math.ceil(width / size)) !== cols || Math.ceil(height / size) !== rows) continue;
      return { size, cols, rows, top, width, height, check, nonce: ((high << 16) | low) >>> 0 };
    }
    throw new Error('认不出这张图：它不是本站生成的，或者被裁剪、缩放、压缩得过多');
  }

  async function restore(image, password) {
    const h = readHeader(image);
    const { check, random } = await derive(password, h.nonce, h.cols * h.rows * 2);
    if (check !== h.check) throw new Error('密码错误');
    const padded = blank(h.cols * h.size, h.rows * h.size);
    const { order, ops } = plan(random, h.cols * h.rows);
    order.forEach((to, from) => move(image, padded, h.size, to + h.top * h.cols, from, ops[from], true));
    const out = blank(h.width, h.height);
    for (let y = 0; y < h.height; y++) {
      const s = y * padded.width * 4;
      out.data.set(padded.data.subarray(s, s + h.width * 4), y * h.width * 4);
    }
    return out;
  }

  root.Scramble = { scramble, restore };
})(globalThis);
