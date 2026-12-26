# 图片打乱与还原

**使用地址：https://matchaparfait222.github.io/image-scramble/**

把图片切成小块，随机换位、旋转、翻转、反色、调换颜色通道，肉眼看不出原图；在同一网站上传打乱后的图即可还原。全部在浏览器里完成，不上传、不保存。

- 可设密码。**不设密码时，任何人用本网站都能还原。**
- 默认导出 JPEG（还原结果与原图有轻微误差），可选 PNG（像素级还原）。
- 打乱后的图请按原图或文件发送，缩放、裁剪后无法还原。
- 超过 1600 万像素的图会先缩小；透明部分变白；动图只保留第一帧；EXIF 信息会去掉。
- 这是视觉遮挡，不是高强度加密：小块内的颜色和纹理仍在，有心人可能通过拼图分析恢复部分内容。

## 本地运行与测试

```bash
python3 -m http.server -d site 8000
node --test test/scramble.test.mjs
python3 test/e2e.py   # 需要 playwright 和 Chrome
```

## 许可证

[MIT](LICENSE)
