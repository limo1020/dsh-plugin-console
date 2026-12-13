# 离线界面回归

从仓库根目录运行。先安装项目依赖，再确保 Node.js 能加载 Playwright，并能启动对应的 Chromium。可以用单独的 Playwright 安装，设置 `PLAYWRIGHT_PATH` 为模块的绝对路径、`DSH_CHROME` 为浏览器可执行文件的路径。它们只用于开发检查。

```powershell
pnpm build
node scripts/ui-regression/build-preview.mjs . ./out/ui-regression.html
node scripts/ui-regression/workbench.cjs ./out/ui-regression.html
node scripts/ui-regression/interactions.cjs ./out/ui-regression.html
node scripts/ui-regression/geometry.cjs ./out/ui-regression.html
```

构建脚本用真实渲染器和样式打出单页。Playwright 从本机文件响应导航，其他网络请求全部中止。示例配置只存在于内存里，不会读写用户的 DSH 配置。

- `workbench.cjs` 检验开屏的空白首帧、描边、填色、归位与清理，还检查点击跳过时是否误触、各页交互、焦点、动效设置、快速点击和 3,000 条清单的滚动边界。
- `interactions.cjs` 检查两处详情的位置与阴影进退、市场图标请求上限、连续切换时每张卡片的动画、长文本首帧、主题动画及兼容模式。再用 2,000 条示例日志检查翻页、跟随、筛选、复制、取消清理与模拟删除失败。
- `geometry.cjs` 组合 12 档窗口宽度、100%／125%／150% 三档文字尺寸、两套主题与两种布局，统计名称、说明、版本、状态和复选框的布局。结果和单独的测试截图写入预览页旁边。
- `screenshots.cjs` 等待字体和过渡完成后截取 README 使用的九张窗口截图。示例选择了 Noto Serif CJK SC，本机缺少该字体时会使用系统回退字体。

需要单个可分享的 HTML 时，用 `node scripts/ui-regression/build-preview.mjs . ./out/demo.html --demo`。这个选项会加入窄屏样式和模拟的检查更新、字体设置等操作。桌面程序和上面的回归页均不加载这两份演示代码。

将截图写到临时目录，检查后再更新文档。如果已生成交互演示，可以在命令末尾加上 `./out/demo.html`，额外拍摄安装进度展开后的窗口。省略输出目录和演示文件时，九张截图直接写入 `docs/screenshots`。

```powershell
node scripts/ui-regression/screenshots.cjs ./out/ui-regression.html ./out/screenshots
```

## 进度和帧率

先生成交互演示，再分别执行以下检查。请让性能脚本单独运行，构建和其他浏览器进程会影响数字。

```powershell
node scripts/ui-regression/build-preview.mjs . ./out/demo.html --demo
node scripts/ui-regression/demo-flow.cjs ./out/demo.html
node scripts/ui-regression/island.cjs ./out/demo.html
node scripts/ui-regression/frames.cjs ./out/demo.html
node scripts/ui-regression/frames.cjs --install ./out/demo.html
node scripts/ui-regression/log-time.cjs ./out/demo.html
```

`demo-flow.cjs` 在触屏视口检查版本恢复点的圆角、滚动、取消回退、检查更新、演示安装、展开进度、跳到日志、配置按钮恢复和 10 秒测量。不会调用包管理器。

`island.cjs` 从模拟进度接口发送超长包名和八位数计数，在 320 到 1360 像素之间测九档宽度，检查进度条居中、文字边界、点外部收起以及展开时完成任务。

`frames.cjs` 可以接收多个 HTML 路径。它按顺序打开每份文件，先测静置 3 秒的布局、主线程任务耗时及 JS 堆占用，再每隔约 650 毫秒切换一次页面，共 8 次。桌面视口为 1320 × 880，触屏视口为 390 × 844，后者的设备像素比为 2。结果给出绘制回调帧率、95 分位帧间隔和超过 50 毫秒的间隔次数。脚本不会模拟手机芯片、发热和省电策略。


`frames.cjs --install` 用 6.1 秒演示安装代替换页。在确认安装后约 1.2 秒展开顶部详情，3.1 秒收起，最后确认进度条已离开。仅适用于支持进度详情的演示文件。

`log-time.cjs` 支持传入多份离线 HTML。每份文件新开页面测 3 次，取中位数。每次用 2,000 条相同结构的模拟记录，关闭动画，直接触发导航点击，记录到日志行出现后下一次绘制回调的时间。这个数字包含渲染与浏览器调度，未计入 Electron 进程通信或真实磁盘读取。
