# 图片打乱与还原

**使用地址：https://matchaparfait222.github.io/image-scramble/**

把图片切成小块，随机换位、旋转、翻转、反色、调换颜色通道，肉眼看不出原图；在同一网站上传即可还原。全部在浏览器里完成，不上传、不保存。图片可以点击选择、拖进页面或直接粘贴，支持多张。

- 可设密码。**不设密码时，任何人用本网站都能还原。**
- 打乱后的图可经受 JPEG 再压缩和整体缩小，不能裁剪。缩小得越多，还原越模糊。
- 默认导出 JPEG，可选 PNG。加密图长宽约为原图的 2 倍；小图会先放大，超大图会缩小（长边最多 2048 像素）。
- 透明部分变白，动图只保留第一帧。
- **这只是视觉遮挡**：拼图算法靠边缘连续性可以复原内容，请勿用于机密图片。

## 本地运行与测试

```bash
python3 -m http.server -d site 8000
node --test test/scramble.test.mjs
python3 test/e2e.py   # 需要 playwright 和 Chrome
```

## 许可证

[MIT](LICENSE)
