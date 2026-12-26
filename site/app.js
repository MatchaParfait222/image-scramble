(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  let queue = []; // 待处理的图片：{ file, label }。来自选择、拖入或粘贴，可以分多次添加
  let urls = [];
  let busy = false;

  function status(message, isError) {
    $('status').textContent = message;
    $('status').classList.toggle('error', !!isError);
  }

  function clearResults() {
    urls.forEach((u) => URL.revokeObjectURL(u));
    urls = [];
    $('results').textContent = '';
    $('save-all').hidden = true;
    status('');
  }

  function showQueue() {
    $('chosen').textContent = queue.length ? `已添加 ${queue.length} 张` : '';
    $('queue').textContent = '';
    queue.forEach((item, index) => {
      const row = document.createElement('li');
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = '移除';
      remove.disabled = busy;
      remove.addEventListener('click', () => {
        queue.splice(index, 1);
        clearResults();
        showQueue();
      });
      row.append(item.label + ' ', remove);
      $('queue').append(row);
    });
    $('clear').hidden = !queue.length;
    $('clear').disabled = $('scramble').disabled = $('restore').disabled = busy;
  }

  function add(files, pasted) {
    if (busy || !files.length) return;
    for (const file of files) {
      queue.push({ file, label: pasted ? `剪贴板图片 ${queue.length + 1}` : file.name });
    }
    clearResults();
    showQueue();
  }

  async function load(file) {
    const source = URL.createObjectURL(file);
    const img = new Image();
    try {
      img.src = source;
      await img.decode();
      return img;
    } catch {
      throw new Error('浏览器打不开这张图片');
    } finally {
      URL.revokeObjectURL(source);
    }
  }

  async function read(file) {
    const img = await load(file);
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    context.fillStyle = '#fff'; // 透明部分铺白
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(img, 0, 0);
    return context.getImageData(0, 0, canvas.width, canvas.height);
  }

  async function paint(out) {
    const canvas = document.createElement('canvas');
    canvas.width = out.width;
    canvas.height = out.height;
    canvas.getContext('2d').putImageData(new ImageData(out.data, out.width, out.height), 0, 0);
    const type = $('png').checked ? 'image/png' : 'image/jpeg';
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, type, 0.92));
    if (!blob) throw new Error('图片太大，导出失败');
    return { blob, ext: type === 'image/png' ? 'png' : 'jpg' };
  }

  function showResult(blob, name, label) {
    const url = URL.createObjectURL(blob);
    urls.push(url);
    const box = document.createElement('figure');
    const img = document.createElement('img');
    img.src = url;
    img.alt = label;
    img.onerror = () => { img.hidden = true; }; // 浏览器显示不了的格式仍可下载
    const link = document.createElement('a');
    link.className = 'button save';
    link.href = url;
    link.download = name;
    link.textContent = '保存图片';
    const caption = document.createElement('figcaption');
    caption.append(label + ' ', link);
    box.append(img, caption);
    $('results').append(box);
  }

  async function run(mode) {
    clearResults();
    if (!queue.length) return status('请先添加图片', true);
    busy = true;
    showQueue();
    const restoring = mode === 'restore';
    const action = restoring ? '还原' : '打乱';
    const password = $('pass').value;
    const stamp = Date.now();
    const failed = [];
    for (let i = 0; i < queue.length; i++) {
      status(`处理中 ${i + 1}/${queue.length}…`);
      try {
        const { blob, ext } = await paint(await Scramble[mode](await read(queue[i].file), password));
        // 文件名不带原名，避免泄露内容
        const name = `${restoring ? 'restored' : 'img'}-${stamp}-${i + 1}.${ext}`;
        showResult(blob, name, queue[i].label);
      } catch (error) {
        failed.push(`${queue[i].label}：${error.message}`); // 一张失败不影响其他
      }
    }
    busy = false;
    showQueue();
    $('save-all').hidden = urls.length < 2;
    status(`${action}完成 ${urls.length} 张` + (failed.length ? `，失败 ${failed.length} 张\n${failed.join('\n')}` : ''), failed.length);
  }

  $('file').addEventListener('change', () => {
    add([...$('file').files]);
    $('file').value = ''; // 允许再次选择同一个文件
  });

  // 整个页面都可以拖放
  const hasFiles = (e) => e.dataTransfer.types.includes('Files');
  for (const type of ['dragenter', 'dragover']) {
    document.addEventListener(type, (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      document.body.classList.add('over');
    });
  }
  document.addEventListener('dragleave', (e) => {
    if (!e.relatedTarget) document.body.classList.remove('over');
  });
  document.addEventListener('drop', (e) => {
    document.body.classList.remove('over');
    if (!hasFiles(e)) return;
    e.preventDefault();
    add([...e.dataTransfer.files]);
  });

  // 粘贴图片；剪贴板里只有文字时不干预（例如往密码框粘贴）
  document.addEventListener('paste', (e) => {
    const files = [...e.clipboardData.files];
    if (!files.length) return;
    e.preventDefault();
    add(files, true);
  });

  $('clear').addEventListener('click', () => {
    queue = [];
    clearResults();
    showQueue();
  });
  $('save-all').addEventListener('click', async () => {
    for (const link of $('results').querySelectorAll('a.save')) {
      link.click();
      await new Promise((resolve) => setTimeout(resolve, 300)); // 间隔太短浏览器会漏下载
    }
  });
  $('scramble').addEventListener('click', () => run('scramble'));
  $('restore').addEventListener('click', () => run('restore'));
})();
