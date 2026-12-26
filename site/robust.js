// 抗压缩加密：密文加 Reed-Solomon 纠错码后画成灰度格子。
// 格子按相对位置采样，所以图片被整体缩放、JPEG 再压缩后仍可读出（不能裁剪）。
// 前几行是黑白文件头，其余每格 1 或 2 bit。
(function (root) {
  'use strict';
  const COLS = [256, 320, 384, 512, 640, 768];
  const N = 255, K = 191; // 每个数据码字可纠正 32 个错误字节
  const HEAD_K = 40, HEAD_N = 80;
  const MAGIC = [0x49, 0x52, 0x42, 0x31]; // "IRB1"
  const LEVELS = { 1: [16, 240], 2: [16, 91, 240, 165] }; // 2 bit 用格雷码：00 01 10 11
  const te = new TextEncoder();

  // ---- GF(256) 上的 Reed-Solomon ----
  const EXP = new Uint8Array(512), LOG = new Uint8Array(256);
  for (let i = 0, x = 1; i < 255; i++) {
    EXP[i] = EXP[i + 255] = x;
    LOG[x] = i;
    x = (x << 1) ^ (x & 128 ? 0x11d : 0);
  }
  const mul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);
  const div = (a, b) => (a ? EXP[(LOG[a] + 255 - LOG[b]) % 255] : 0);

  const generators = {};
  function generator(nsym) {
    if (!generators[nsym]) {
      let g = [1];
      for (let i = 0; i < nsym; i++) {
        const next = [...g, 0];
        for (let j = 0; j < g.length; j++) next[j + 1] ^= mul(g[j], EXP[i]);
        g = next;
      }
      generators[nsym] = g;
    }
    return generators[nsym];
  }

  function rsEncode(message, nsym) {
    const g = generator(nsym);
    const out = new Uint8Array(message.length + nsym);
    out.set(message);
    for (let i = 0; i < message.length; i++) {
      const factor = out[i];
      if (factor) for (let j = 1; j < g.length; j++) out[i + j] ^= mul(g[j], factor);
    }
    out.set(message);
    return out;
  }

  // 原地纠错；错误太多时返回 false
  function rsCorrect(word, nsym) {
    const syndromes = () => Array.from({ length: nsym }, (_, i) => word.reduce((s, c) => mul(s, EXP[i]) ^ c, 0));
    const S = syndromes();
    if (S.every((s) => !s)) return true;
    let C = [1], B = [1], L = 0, m = 1, b = 1; // Berlekamp-Massey，低次项在前
    for (let n = 0; n < nsym; n++) {
      let d = S[n];
      for (let i = 1; i <= L; i++) d ^= mul(C[i] || 0, S[n - i]);
      if (!d) { m++; continue; }
      const previous = C.slice(), scale = div(d, b);
      for (let i = 0; i < B.length; i++) C[i + m] = (C[i + m] || 0) ^ mul(scale, B[i]);
      for (let i = 0; i < C.length; i++) C[i] = C[i] || 0;
      if (2 * L <= n) { L = n + 1 - L; B = previous; b = d; m = 1; } else m++;
    }
    if (2 * L > nsym) return false;
    const omega = Array.from({ length: nsym }, (_, i) => {
      let v = 0;
      for (let j = 0; j <= i; j++) v ^= mul(C[j] || 0, S[i - j]);
      return v;
    });
    const evaluate = (poly, x) => poly.reduceRight((v, c) => mul(v, x) ^ c, 0);
    const derivative = C.slice(1).map((c, i) => (i % 2 ? 0 : c));
    let found = 0;
    for (let j = 0; j < word.length; j++) {
      const inverse = EXP[(255 - j) % 255];
      if (evaluate(C, inverse)) continue;
      const down = evaluate(derivative, inverse);
      if (!down) return false;
      word[word.length - 1 - j] ^= mul(EXP[j], div(evaluate(omega, inverse), down));
      found++;
    }
    return found === L && syndromes().every((s) => !s);
  }

  // ---- 布局 ----
  const headRows = (cols) => Math.ceil((HEAD_N * 8) / cols);
  const blocksFor = (cols, rows, bits) => Math.floor((cols * (rows - headRows(cols)) * bits) / 8 / N);

  // strength: 'normal'（2 bit，4 像素格）或 'high'（1 bit，8 像素格，更耐缩放）
  function layout(width, height, strength) {
    const bits = strength === 'high' ? 1 : 2, cell = strength === 'high' ? 8 : 4;
    const options = strength === 'high' ? [256, 320] : COLS;
    // 输出宽高约为原图的 2 倍
    let cols = options.find((c) => c * cell >= width * 2) || options[options.length - 1];
    const ratio = Math.min(4, Math.max(0.25, height / width)); // 过于细长的图限制比例
    let rows = Math.max(headRows(cols) + 1, Math.round(cols * ratio));
    rows = Math.min(rows, Math.floor((cols === 256 ? 1024 : 768) * (768 / cols)));
    while (blocksFor(cols, rows, bits) < 2) rows++;
    const blocks = blocksFor(cols, rows, bits);
    // 可容纳的文件内容字节数：扣掉 GCM 校验和与元数据
    return { cols, rows, bits, cell, blocks, capacity: blocks * K - 16 - 120 };
  }

  async function deriveKey(password, salt) {
    const base = await crypto.subtle.importKey('raw', te.encode(password.normalize('NFC')), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 600000 },
      base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }

  async function encrypt(data, type, password, plan) {
    if (password.length < 8) throw new Error('加密需要至少 8 个字符的密码');
    const { cols, rows, bits, cell, blocks, capacity } = plan;
    if (data.length > capacity) throw new Error('内容超出这张加密图的容量');
    const meta = te.encode(JSON.stringify({ t: String(type).slice(0, 60) }));
    const plain = new Uint8Array(blocks * K - 16);
    const view = new DataView(plain.buffer);
    view.setUint16(0, meta.length);
    plain.set(meta, 2);
    view.setUint32(2 + meta.length, data.length);
    plain.set(data, 6 + meta.length);
    const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
    const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await deriveKey(password, salt), plain));
    const stream = new Uint8Array(blocks * N);
    for (let b = 0; b < blocks; b++) { // 交织：局部损坏分摊到各个码字
      const word = rsEncode(cipher.subarray(b * K, (b + 1) * K), N - K);
      for (let j = 0; j < N; j++) stream[j * blocks + b] = word[j];
    }
    const head = new Uint8Array(HEAD_K);
    head.set(MAGIC);
    new DataView(head.buffer).setUint16(4, cols);
    new DataView(head.buffer).setUint16(6, rows);
    head[8] = bits;
    head.set(salt, 9);
    head.set(iv, 25);
    const headWord = rsEncode(head, HEAD_N - HEAD_K);

    const width = cols * cell, height = rows * cell;
    const out = new Uint8ClampedArray(width * height * 4).fill(255);
    const bitAt = (bytes, i) => (i >> 3 < bytes.length ? (bytes[i >> 3] >> (7 - (i & 7))) & 1 : (Math.random() < 0.5 ? 1 : 0));
    const top = headRows(cols);
    for (let i = 0; i < cols * rows; i++) {
      let level;
      if (i < top * cols) level = LEVELS[1][bitAt(headWord, i)];
      else {
        const at = (i - top * cols) * bits;
        level = bits === 1 ? LEVELS[1][bitAt(stream, at)] : LEVELS[2][bitAt(stream, at) * 2 + bitAt(stream, at + 1)];
      }
      for (let y = 0; y < cell; y++) {
        const start = ((Math.floor(i / cols) * cell + y) * width + (i % cols) * cell) * 4;
        for (let x = 0; x < cell; x++) out.fill(level, start + x * 4, start + x * 4 + 3);
      }
    }
    return { width, height, data: out };
  }

  // 取格子中央区域的平均亮度
  function sample(image, cols, rows, i) {
    const w = image.width / cols, h = image.height / rows;
    const left = (i % cols) * w, top = Math.floor(i / cols) * h;
    const x0 = Math.floor(left + w * 0.25), x1 = Math.max(x0 + 1, Math.ceil(left + w * 0.75));
    const y0 = Math.floor(top + h * 0.25), y1 = Math.max(y0 + 1, Math.ceil(top + h * 0.75));
    let sum = 0;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) sum += image.data[(y * image.width + x) * 4 + 1];
    return sum / ((x1 - x0) * (y1 - y0));
  }

  function readHeader(image) {
    for (const cols of COLS) {
      // 行数未知：文件头在最上方，按方形格子的假设采样
      const size = image.width / cols;
      const guess = Math.round(image.height / size);
      for (const rows of [guess, guess - 1, guess + 1]) {
        if (rows <= headRows(cols)) continue;
        const word = new Uint8Array(HEAD_N);
        for (let i = 0; i < HEAD_N * 8; i++) if (sample(image, cols, rows, i) > 128) word[i >> 3] |= 128 >> (i & 7);
        if (!rsCorrect(word, HEAD_N - HEAD_K)) continue;
        const view = new DataView(word.buffer);
        if (MAGIC.some((v, i) => word[i] !== v) || view.getUint16(4) !== cols || view.getUint16(6) !== rows) continue;
        return { cols, rows, bits: word[8], salt: word.slice(9, 25), iv: word.slice(25, 37) };
      }
    }
    return null;
  }

  // 返回 { data, type }；不是抗压缩加密图时返回 null
  async function decrypt(image, password) {
    const head = readHeader(image);
    if (!head) return null;
    if (!password) throw new Error('这张图已加密，请输入密码');
    const { cols, rows, bits } = head;
    const blocks = blocksFor(cols, rows, bits), top = headRows(cols);
    const stream = new Uint8Array(blocks * N);
    const levels = LEVELS[bits];
    for (let c = 0; c * bits < stream.length * 8; c++) {
      const value = sample(image, cols, rows, top * cols + c);
      let best = 0;
      levels.forEach((level, k) => { if (Math.abs(level - value) < Math.abs(levels[best] - value)) best = k; });
      for (let b = 0; b < bits; b++) {
        const at = c * bits + b;
        if ((best >> (bits - 1 - b)) & 1) stream[at >> 3] |= 128 >> (at & 7);
      }
    }
    const cipher = new Uint8Array(blocks * K);
    for (let b = 0; b < blocks; b++) {
      const word = new Uint8Array(N);
      for (let j = 0; j < N; j++) word[j] = stream[j * blocks + b];
      if (!rsCorrect(word, N - K)) throw new Error('图片损坏太严重（压缩或缩小得过多，或被裁剪过）');
      cipher.set(word.subarray(0, K), b * K);
    }
    let plain;
    try {
      plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: head.iv },
        await deriveKey(password, head.salt), cipher));
    } catch {
      throw new Error('密码错误');
    }
    const view = new DataView(plain.buffer);
    const metaLength = view.getUint16(0);
    const meta = JSON.parse(new TextDecoder().decode(plain.subarray(2, 2 + metaLength)));
    const start = 6 + metaLength;
    return { data: plain.slice(start, start + view.getUint32(2 + metaLength)), type: String(meta.t) };
  }

  root.Robust = { layout, encrypt, decrypt, rsEncode, rsCorrect };
})(globalThis);
