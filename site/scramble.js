// 把图片切成 8×8 的小块，随机换位、旋转、翻转、反色、调换颜色通道。
// 每个小块外面加 4 像素缓冲边（复制边缘像素），压缩时相邻块的渗色落在缓冲边里，还原时丢弃。
// 输出图最上面几行是黑白方块组成的文件头。读取时按相对位置采样，所以整体缩放后仍能还原。
// 图像数据按 {data, width, height} 处理。
(function (root) {
  'use strict';
  const BLOCK = 8, MARGIN = 4, CELL = BLOCK + MARGIN * 2; // 16，与 JPEG 的网格对齐
  const MAGIC = 0x5c33;
  const FIELDS = 7; // 标记、宽、高、随机数(2)、密码校验、校验和，各 16 bit
  const MIN_COLS = 8;

  const PERMS = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];

  const blank = (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4).fill(255) });

  // 缩放：缩小时按面积平均，放大时双线性
  function resize(image, width, height) {
    if (image.width === width && image.height === height) return image;
    const axis = (from, to) => Array.from({ length: to }, (_, i) => {
      const scale = from / to;
      if (scale <= 1) { // 放大
        const x = Math.min(from - 1, Math.max(0, (i + 0.5) * scale - 0.5));
        const a = Math.floor(x), f = x - a;
        return [[a, 1 - f], [Math.min(from - 1, a + 1), f]];
      }
      const start = i * scale, end = start + scale, taps = [];
      for (let p = Math.floor(start); p < end && p < from; p++) {
        taps.push([p, (Math.min(end, p + 1) - Math.max(start, p)) / scale]);
      }
      return taps;
    });
    const xs = axis(image.width, width), ys = axis(image.height, height);
    const middle = new Float32Array(width * image.height * 3);
    for (let y = 0; y < image.height; y++) {
      for (let x = 0; x < width; x++) {
        for (const [p, w] of xs[x]) {
          for (let c = 0; c < 3; c++) middle[(y * width + x) * 3 + c] += image.data[(y * image.width + p) * 4 + c] * w;
        }
      }
    }
    const out = blank(width, height);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        for (let c = 0; c < 3; c++) {
          let v = 0;
          for (const [p, w] of ys[y]) v += middle[(p * width + x) * 3 + c] * w;
          out.data[(y * width + x) * 4 + c] = v;
        }
      }
    }
    return out;
  }

  // 实际打乱时用的尺寸：小图放大（更耐压缩），超大图缩小。输出长宽是它的 2 倍
  function workSize(width, height) {
    const long = Math.max(width, height);
    let scale = Math.min(Math.max(long, 960), 2048) / long;
    scale = Math.min(scale, Math.sqrt(4e6 / (width * height)));
    return [Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale))];
  }

  function grid(width, height) {
    const [w, h] = workSize(width, height);
    const cols = Math.max(MIN_COLS, Math.ceil(w / BLOCK));
    return { w, h, cols, rows: Math.ceil(h / BLOCK), top: Math.ceil((FIELDS * 16) / cols) };
  }

  // 由密码和随机数派生：密码校验值 + 任意多的伪随机数
  async function derive(password, nonce, count) {
    const enc = new TextEncoder();
    const base = await crypto.subtle.importKey('raw', enc.encode(password.normalize('NFC')), 'PBKDF2', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', iterations: 200000,
      salt: enc.encode('image-scramble:v2:' + nonce) }, base, 272);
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
    return { order, ops: Array.from({ length: n }, (_, i) => random[n + i] % 96) }; // 8 种朝向 × 2 反色 × 6 通道顺序
  }

  // 块内坐标 (x, y) 经 op 旋转翻转后的位置
  function turn(x, y, op) {
    let u = op & 4 ? y : x, v = op & 4 ? x : y;
    if (op & 1) u = BLOCK - 1 - u;
    if (op & 2) v = BLOCK - 1 - v;
    return [u, v];
  }

  // 按 op 反色并调换通道地复制一个像素；reverse 时做逆操作
  function copy(src, s, dst, d, op, reverse) {
    const invert = op & 8, perm = PERMS[op >> 4];
    for (let c = 0; c < 3; c++) {
      const value = src.data[s + (reverse ? c : perm[c])];
      dst.data[d + (reverse ? perm[c] : c)] = invert ? 255 - value : value;
    }
  }

  const checksum = (fields) => fields.reduce((sum, v) => (Math.imul(sum, 31) + v) & 0xffff, 7);

  async function scramble(image, password) {
    if (image.width > 65535 || image.height > 65535) throw new Error('图片尺寸过大');
    const { w, h, cols, rows, top } = grid(image.width, image.height);
    const work = resize(image, w, h);
    const nonce = crypto.getRandomValues(new Uint32Array(1))[0];
    const { check, random } = await derive(password, nonce, cols * rows * 2);
    const { order, ops } = plan(random, cols * rows);
    const out = blank(cols * CELL, (rows + top) * CELL);
    const inside = (v) => Math.min(BLOCK - 1, Math.max(0, v - MARGIN));

    for (let from = 0; from < cols * rows; from++) {
      const fx = (from % cols) * BLOCK, fy = Math.floor(from / cols) * BLOCK;
      const to = order[from] + top * cols, op = ops[from];
      const tx = (to % cols) * CELL, ty = Math.floor(to / cols) * CELL;
      // 先得到变换后的小块
      const tile = blank(BLOCK, BLOCK);
      for (let y = 0; y < BLOCK; y++) {
        for (let x = 0; x < BLOCK; x++) {
          const [u, v] = turn(x, y, op);
          const s = (Math.min(h - 1, fy + y) * w + Math.min(w - 1, fx + x)) * 4;
          copy(work, s, tile, (v * BLOCK + u) * 4, op, false);
        }
      }
      for (let y = 0; y < CELL; y++) {
        for (let x = 0; x < CELL; x++) {
          const s = (inside(y) * BLOCK + inside(x)) * 4;
          out.data.set(tile.data.subarray(s, s + 3), ((ty + y) * out.width + tx + x) * 4);
        }
      }
    }

    const fields = [MAGIC, image.width, image.height, nonce >>> 16, nonce & 0xffff, check];
    fields.push(checksum(fields));
    for (let i = 0; i < top * cols; i++) {
      // 多出来的格子随机填黑白
      const bit = i < FIELDS * 16 ? (fields[i >> 4] >> (15 - (i & 15))) & 1 : random[i] & 1;
      for (let y = 0; y < CELL; y++) {
        const at = ((Math.floor(i / cols) * CELL + y) * out.width + (i % cols) * CELL) * 4;
        for (let x = 0; x < CELL; x++) out.data.fill(bit ? 255 : 0, at + x * 4, at + x * 4 + 3);
      }
    }
    return out;
  }

  // 取格子中央的平均亮度来读一位
  function readBit(image, cols, rows, i) {
    const w = image.width / cols, h = image.height / rows;
    const cx = Math.floor(((i % cols) + 0.5) * w), cy = Math.floor((Math.floor(i / cols) + 0.5) * h);
    const r = Math.floor(Math.min(w, h) / 4);
    let sum = 0, count = 0;
    for (let y = cy - r; y <= cy + r; y++) {
      for (let x = cx - r; x <= cx + r; x++) {
        sum += image.data[(y * image.width + x) * 4 + 1];
        count++;
      }
    }
    return sum / count > 127 ? 1 : 0;
  }

  function readHeader(image) {
    // 缩放过的图不知道原来有多少列，逐一尝试；靠标记、校验和与尺寸一致性确认
    for (let cols = MIN_COLS; cols <= Math.min(400, image.width / 3); cols++) {
      const guess = Math.round(image.height / (image.width / cols));
      for (const total of [guess, guess - 1, guess + 1]) {
        if (total < 2) continue;
        const fields = [];
        for (let f = 0; f < FIELDS; f++) {
          let value = 0;
          for (let b = 0; b < 16; b++) value = (value << 1) | readBit(image, cols, total, f * 16 + b);
          fields.push(value);
          if (f === 0 && value !== MAGIC) break;
        }
        const [magic, width, height, high, low, check, sum] = fields;
        if (magic !== MAGIC || !width || !height || sum !== checksum(fields.slice(0, 6))) continue;
        const g = grid(width, height);
        if (g.cols !== cols || g.rows + g.top !== total) continue;
        return { ...g, width, height, check, nonce: ((high << 16) | low) >>> 0 };
      }
    }
    throw new Error('认不出这张图：它不是本站打乱的，或者被裁剪、缩小得过多');
  }

  async function restore(image, password) {
    const head = readHeader(image);
    const { width, height, w, h, cols, rows, top } = head;
    const { check, random } = await derive(password, head.nonce, cols * rows * 2);
    if (check !== head.check) throw new Error('密码错误');
    const { order, ops } = plan(random, cols * rows);
    const src = resize(image, cols * CELL, (rows + top) * CELL); // 被缩放过就先拉回原尺寸
    const work = blank(w, h);
    for (let from = 0; from < cols * rows; from++) {
      const fx = (from % cols) * BLOCK, fy = Math.floor(from / cols) * BLOCK;
      const to = order[from] + top * cols, op = ops[from];
      const tx = (to % cols) * CELL + MARGIN, ty = Math.floor(to / cols) * CELL + MARGIN;
      for (let y = 0; y < BLOCK && fy + y < h; y++) {
        for (let x = 0; x < BLOCK && fx + x < w; x++) {
          const [u, v] = turn(x, y, op);
          copy(src, ((ty + v) * src.width + tx + u) * 4, work, ((fy + y) * w + fx + x) * 4, op, true);
        }
      }
    }
    return width < w ? resize(work, width, height) : work;
  }

  root.Scramble = { scramble, restore, resize };
})(globalThis);
