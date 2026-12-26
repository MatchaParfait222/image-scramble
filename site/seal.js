// 强加密：把整个图片文件用 AES-256-GCM 加密，密文当作像素写进一张 PNG。
// PNG 的读写自己实现（不经过画布），保证逐字节准确。
// 像素内容：标记(4) | salt(16) | iv(12) | 密文长度(4) | 密文 | 随机填充
(function (root) {
  'use strict';
  const MAX_BYTES = 40 * 1024 * 1024;
  const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
  const MAGIC = [0x49, 0x45, 0x4e, 0x31]; // "IEN1"
  const HEAD = 36;
  const te = new TextEncoder();

  const CRC = Uint32Array.from({ length: 256 }, (_, n) => {
    for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
    return n >>> 0;
  });

  function chunk(type, data) {
    const out = new Uint8Array(data.length + 12);
    const view = new DataView(out.buffer);
    view.setUint32(0, data.length);
    out.set(te.encode(type), 4);
    out.set(data, 8);
    let crc = 0xffffffff;
    for (let i = 4; i < data.length + 8; i++) crc = CRC[(crc ^ out[i]) & 255] ^ (crc >>> 8);
    view.setUint32(data.length + 8, (crc ^ 0xffffffff) >>> 0);
    return out;
  }

  const pipe = async (parts, transform) =>
    new Uint8Array(await new Response(new Blob(parts).stream().pipeThrough(transform)).arrayBuffer());

  function random(length) {
    const out = new Uint8Array(length);
    for (let i = 0; i < length; i += 65536) crypto.getRandomValues(out.subarray(i, i + 65536));
    return out;
  }

  async function deriveKey(password, salt) {
    const base = await crypto.subtle.importKey('raw', te.encode(password.normalize('NFC')), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 600000 },
      base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }

  async function writePng(bytes) {
    const width = Math.max(8, Math.ceil(Math.sqrt(bytes.length / 3)));
    const height = Math.ceil(bytes.length / 3 / width);
    const stride = width * 3;
    const pixels = random(stride * height);
    pixels.set(bytes);
    const raw = new Uint8Array((stride + 1) * height); // 每行开头的过滤类型保持 0
    for (let y = 0; y < height; y++) raw.set(pixels.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
    const header = new Uint8Array(13);
    const view = new DataView(header.buffer);
    view.setUint32(0, width);
    view.setUint32(4, height);
    header.set([8, 2, 0, 0, 0], 8); // 8 位 RGB
    return new Blob([new Uint8Array(SIGNATURE), chunk('IHDR', header),
      chunk('IDAT', await pipe([raw], new CompressionStream('deflate'))), chunk('IEND', new Uint8Array())],
      { type: 'image/png' });
  }

  // 读出 8 位 RGB/RGBA PNG 的 RGB 字节；不是这种 PNG 时返回 null
  async function readPng(file) {
    if (file.length < 33 || SIGNATURE.some((v, i) => file[i] !== v)) return null;
    const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
    const width = view.getUint32(16), height = view.getUint32(20);
    const bpp = file[25] === 2 ? 3 : file[25] === 6 ? 4 : 0;
    if (!bpp || file[24] !== 8 || file[28] !== 0 || !width || !height || width * height > 30e6) return null;
    const parts = [];
    for (let at = 8; at + 12 <= file.length; at += view.getUint32(at) + 12) {
      if (String.fromCharCode(...file.subarray(at + 4, at + 8)) === 'IDAT') {
        parts.push(file.subarray(at + 8, at + 8 + view.getUint32(at)));
      }
    }
    const raw = await pipe(parts, new DecompressionStream('deflate'));
    const stride = width * bpp;
    if (raw.length !== (stride + 1) * height) return null;
    const out = new Uint8Array(width * height * 3);
    let prev = new Uint8Array(stride);
    for (let y = 0; y < height; y++) {
      const filter = raw[y * (stride + 1)];
      const row = raw.slice(y * (stride + 1) + 1, (y + 1) * (stride + 1));
      for (let i = 0; filter && i < stride; i++) { // 别的软件重新保存过时可能用了行过滤
        const a = i < bpp ? 0 : row[i - bpp], b = prev[i], c = i < bpp ? 0 : prev[i - bpp];
        const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        row[i] += filter === 1 ? a : filter === 2 ? b : filter === 3 ? (a + b) >> 1 : pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      for (let x = 0; x < width; x++) out.set(row.subarray(x * bpp, x * bpp + 3), (y * width + x) * 3);
      prev = row;
    }
    return out;
  }

  async function encrypt(data, name, type, password) {
    if (password.length < 8) throw new Error('强加密需要至少 8 个字符的密码');
    if (data.length > MAX_BYTES) throw new Error('文件超过 40 MB 上限');
    const meta = te.encode(JSON.stringify({ n: String(name).slice(0, 200), t: String(type).slice(0, 100) }));
    const plain = new Uint8Array(2 + meta.length + data.length);
    plain.set([meta.length >> 8, meta.length & 255]);
    plain.set(meta, 2);
    plain.set(data, 2 + meta.length);
    const salt = random(16), iv = random(12);
    const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await deriveKey(password, salt), plain));
    const bytes = new Uint8Array(HEAD + cipher.length);
    bytes.set(MAGIC);
    bytes.set(salt, 4);
    bytes.set(iv, 20);
    new DataView(bytes.buffer).setUint32(32, cipher.length);
    bytes.set(cipher, HEAD);
    return writePng(bytes);
  }

  // 返回 { data, name, type }；不是强加密图片时返回 null
  async function decrypt(file, password) {
    const bytes = await readPng(file);
    if (!bytes || bytes.length < HEAD || MAGIC.some((v, i) => bytes[i] !== v)) return null;
    if (!password) throw new Error('这张图已加密，请输入密码');
    const length = new DataView(bytes.buffer).getUint32(32);
    let plain;
    try {
      plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.subarray(20, 32) },
        await deriveKey(password, bytes.subarray(4, 20)), bytes.subarray(HEAD, HEAD + length)));
    } catch {
      throw new Error('密码错误，或图片已损坏');
    }
    const end = 2 + ((plain[0] << 8) | plain[1]);
    const meta = JSON.parse(new TextDecoder().decode(plain.subarray(2, end)));
    return { data: plain.slice(end), name: String(meta.n), type: String(meta.t) };
  }

  root.Seal = { encrypt, decrypt };
})(globalThis);
