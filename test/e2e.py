"""在 Chrome 里打乱一张图，分别经 JPEG、PNG 保存后还原，比较像素误差。"""
import base64, functools, http.server, pathlib, tempfile, threading
from playwright.sync_api import sync_playwright, expect

# 画一张有明显特征的图
DRAW = '''() => {
  const c = document.createElement('canvas'); c.width = 900; c.height = 600;
  const g = c.getContext('2d');
  const grad = g.createLinearGradient(0, 0, 900, 600);
  grad.addColorStop(0, '#2563eb'); grad.addColorStop(1, '#f97316');
  g.fillStyle = grad; g.fillRect(0, 0, 900, 600);
  g.fillStyle = '#fde047'; g.beginPath(); g.arc(300, 300, 180, 0, 7); g.fill();
  g.fillStyle = '#111'; g.font = 'bold 160px sans-serif'; g.fillText('HELLO', 380, 340);
  return c.toDataURL('image/png').split(',')[1];
}'''
# 两张图的平均像素误差
DIFF = '''async ([a, b]) => {
  const read = async (s) => {
    const img = await createImageBitmap(await (await fetch('data:image/png;base64,' + s)).blob());
    const c = new OffscreenCanvas(img.width, img.height), g = c.getContext('2d');
    g.drawImage(img, 0, 0); return g.getImageData(0, 0, img.width, img.height);
  };
  const [x, y] = [await read(a), await read(b)];
  if (x.width !== y.width || x.height !== y.height) return 999;
  return x.data.reduce((sum, v, i) => sum + Math.abs(v - y.data[i]), 0) / x.data.length;
}'''

site = pathlib.Path(__file__).resolve().parent.parent / 'site'
handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(site))
server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), handler)
threading.Thread(target=server.serve_forever, daemon=True).start()
base = f'http://127.0.0.1:{server.server_port}/'
work = pathlib.Path(tempfile.mkdtemp())

with sync_playwright() as p:
    browser = p.chromium.launch(channel='chrome')
    helper = browser.new_page()  # 没有 CSP 的空白页，用来画图和比较
    page = browser.new_page(accept_downloads=True)
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.goto(base)
    original = helper.evaluate(DRAW)
    source = work / 'a.png'
    source.write_bytes(base64.b64decode(original))

    def run(path, button, target):
        page.click('#clear') if page.is_visible('#clear') else None
        page.set_input_files('#file', str(path))
        page.click(button)
        expect(page.locator('#status')).to_contain_text('完成', timeout=30000)
        with page.expect_download() as info:
            page.click('#results a.save')
        info.value.save_as(work / target)
        return base64.b64encode((work / target).read_bytes()).decode()

    # 强加密：经过加密、下载、还原后逐字节一致
    page.fill('#pass', 'password123')
    run(source, '#scramble', 'sealed.png')
    run(work / 'sealed.png', '#restore', 'opened.png')
    assert (work / 'opened.png').read_bytes() == source.read_bytes()
    (work / 'sealed.png').rename('shot-sealed.png')
    # 抗压缩、抗缩放加密：用画布模拟聊天软件的缩放和再压缩
    TRANSFORM = """async ([data, scale, quality]) => {
      const img = await createImageBitmap(await (await fetch('data:image/jpeg;base64,' + data)).blob());
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      return c.toDataURL('image/jpeg', quality).split(',')[1];
    }"""
    for method, scale, quality in (('robust', 1, 0.7), ('robust', 0.8, 0.8), ('robust-high', 0.5, 0.7)):
        page.select_option('#mode', method)
        sent = run(source, '#scramble', 'robust.jpg')
        (work / 'received.jpg').write_bytes(base64.b64decode(helper.evaluate(TRANSFORM, [sent, scale, quality])))
        out = run(work / 'received.jpg', '#restore', 'back.bin')
        print(method, scale, quality, page.inner_text('#status'), len(base64.b64decode(out)))
        assert page.locator('#results img').evaluate('i => i.decode().then(() => i.naturalWidth)') > 200
    (work / 'robust.jpg').rename('shot-robust.jpg')
    page.select_option('#mode', 'puzzle')
    page.fill('#pass', 'secret')
    for png, ext, limit in ((False, 'jpg', 6), (True, 'png', 0)):
        page.set_checked('#png', png)
        mixed = run(source, '#scramble', 'mixed.' + ext)
        restored = run(work / ('mixed.' + ext), '#restore', 'restored.' + ext)
        error = helper.evaluate(DIFF, [original, restored])
        print(ext, '平均像素误差', round(error, 2))
        assert error <= limit, error
        (work / ('mixed.' + ext)).rename(pathlib.Path('shot-mixed.' + ext))
    # 一次粘贴两张，再拖入两张（其中一个是坏文件），应当累加并逐张处理
    page.reload()
    page.select_option('#mode', 'puzzle')
    send = """([kind, data, names]) => {
        const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
        const transfer = new DataTransfer();
        for (const name of names) {
          transfer.items.add(new File([name === 'bad.png' ? 'x' : bytes], name, { type: 'image/png' }));
        }
        const event = kind === 'drop'
          ? new DragEvent('drop', { dataTransfer: transfer, bubbles: true, cancelable: true })
          : new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true });
        document.body.dispatchEvent(event);
    }"""
    page.evaluate(send, ['paste', original, ['a.png', 'b.png']])
    page.evaluate(send, ['drop', original, ['c.png', 'bad.png']])
    expect(page.locator('#chosen')).to_have_text('已添加 4 张')
    page.click('#scramble')
    expect(page.locator('#status')).to_contain_text('加密完成 3 张，失败 1 张', timeout=60000)
    expect(page.locator('#results figure')).to_have_count(3)
    downloads = []
    page.on('download', lambda d: downloads.append(d.suggested_filename))
    page.click('#save-all')
    page.wait_for_timeout(2000)
    assert len(set(downloads)) == 3, downloads
    source.rename('shot-original.png')
    assert not errors, errors
    browser.close()
server.shutdown()
print('e2e 通过')
