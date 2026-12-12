# 已安装插件布局回归

先安装项目锁定的依赖。从项目根目录执行：

```text
node scripts/ui-regression/build-preview.mjs . ./out/ui-regression.html
node scripts/ui-regression/geometry.cjs ./out/ui-regression.html
```

需要能加载的 Playwright 和 Chromium；可将 `PLAYWRIGHT_PATH` 指向独立安装的 Playwright 模块，将 `DSH_CHROME` 指向自备的 Chromium。测试不会连接 DSH、账户或网络。

测试用真实渲染器和固定的模拟清单，在 1000–1920px 的 12 档宽度、100/125/150% 三档字体缩放、浅色/深色、列表/网格上检查名称、说明、版本、状态和复选框的布局。它输出截图和逐组 JSON。仅在复现旧版三列网格截图时附加 `--reproduce`。
