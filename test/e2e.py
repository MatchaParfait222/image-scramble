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
        page.set_input_files('#file', str(path))
        page.click(button)
        expect(page.locator('#status')).to_contain_text('完成', timeout=30000)
        with page.expect_download() as info:
            page.click('#save')
        info.value.save_as(work / target)
        return base64.b64encode((work / target).read_bytes()).decode()

    page.fill('#pass', 'secret')
    for png, ext, limit in ((False, 'jpg', 6), (True, 'png', 0)):
        page.set_checked('#png', png)
        mixed = run(source, '#scramble', 'mixed.' + ext)
        restored = run(work / ('mixed.' + ext), '#restore', 'restored.' + ext)
        error = helper.evaluate(DIFF, [original, restored])
        print(ext, '平均像素误差', round(error, 2))
        assert error <= limit, error
        (work / ('mixed.' + ext)).rename(pathlib.Path('shot-mixed.' + ext))
    # 拖入和粘贴
    for kind in ('drop', 'paste'):
        page.reload()
        page.evaluate("""([kind, data]) => {
            const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
            const transfer = new DataTransfer();
            transfer.items.add(new File([bytes], 'b.png', { type: 'image/png' }));
            const event = kind === 'drop'
              ? new DragEvent('drop', { dataTransfer: transfer, bubbles: true, cancelable: true })
              : new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true });
            document.body.dispatchEvent(event);
        }""", [kind, original])
        expect(page.locator('#chosen')).to_contain_text('已选择')
        page.click('#scramble')
        expect(page.locator('#status')).to_contain_text('打乱完成')
    source.rename('shot-original.png')
    assert not errors, errors
    browser.close()
server.shutdown()
print('e2e 通过')
