# DSH 插件台

面向 Windows 的 DeepSeek Harness 插件管理工具：查看已装插件、检查更新、管理配置和重启后的加载状态。

[下载已发布的 Windows x64 安装包](https://github.com/limo1020/dsh-plugin-console/releases/latest)

![浅色插件库](docs/screenshots/plugin-library-light.png)
![深色插件库](docs/screenshots/plugin-library-dark.png)

另见：[逐项更新结果](docs/screenshots/update-results.png) · [插件市场](docs/screenshots/plugin-market.png) · [字体预览](docs/screenshots/font-settings.png)。截图使用示例配置。

## 快速开始

1. 运行 Releases 中的 `DSH-Plugin-Console-<版本>-setup.exe`。如果从未运行 DSH，先启动一次 DSH 创建配置。
2. 在窗口顶栏切换桌面端／Web 端；其他配置由同一处的下拉选择。插件台会检测数据目录和运行时；找不到时可在「环境与设置」指定。
3. 选中插件查看安装来源、磁盘版本与加载状态。改变加载设置后，重启 DSH 生效。

默认浅色、网络直连。代理字段留空即直连；更新不会覆盖已有代理。可在「环境与设置」改主题、动效与网络。已配置的代理在允许回退时可回到直连；带认证的密码由系统安全存储保护。

## 常用操作

| 需要做什么 | 在哪里操作 |
| --- | --- |
| 安装 npm、GitHub、tarball 或本地链接 | 「安装插件」；智能输入支持 GitHub 完整仓库链接或准确的 npm 包名。先读预检，点安装确认后才写入。已预检到确切版本且未安装的普通 npm 包可排入本次会话队列，确认开始后串行执行，异常时暂停。 |
| 浏览插件市场 | 左侧「插件市场」。点「已安装」只看当前配置中与目录匹配的插件；完整本机清单仍在「插件库」。可以先看内置目录；远端刷新不影响已出现的内容。点插件详情看作者提供的截图。 |
| 检查或批量更新 | 「插件库」的更新概览可直接点「更新全部」，也可点「可更新」查看清单。更新前看目标版本、来源和有对应标签的发布说明；更新后看逐项磁盘结果。失败、取消、跳过和未核实分开显示。 |
| 更新提醒和锁定 | 常规设置里的插件更新提醒默认关闭，可忽略指定版本；插件详情可锁定批量更新，仍可手动更新。不是客户端自更新。 |
| 导出、导入和比较配置 | 在插件库工具条直接点「导出清单」，导入默认只补缺；同名差异不覆盖安装。所选符合条件的 npm 项只能另行确认移出加载列表。「配置对比」不切换配置、不写文件。 |
| 回退一个插件 | 在详情或「版本恢复点」挑选仍匹配状态的普通 npm 回退点。需要官方配置锁，旧版本必须还可下载；不会恢复整个配置或完整依赖树。 |
| 排查加载、网络或兼容问题 | 插件详情显示清单声明，不等于运行验证。「运行日志」可按级别筛选、查看操作历史和复制脱敏诊断；「环境」提供只读健康检查。 |
| 调整字体和动效 | 「字体」支持中英实时预览，点应用才保存；字形缺失时由系统提供备用字体。外观可减弱或关闭动效。 |

外部工具改过配置后，切回窗口会只读刷新当前列表；不会因此安装插件或检查远端版本。可按配置记住筛选；市场收藏保存在本机。快捷键：`Ctrl+K` 搜索、`Ctrl+Shift+P` 切配置、`Ctrl+Shift+L` 看日志、`Ctrl+Shift+R` 刷新列表。

## 数据与边界

插件台从 `DSH_HOME/profiles/<profile>/package.json` 读依赖和加载名单，从磁盘核对实际版本。变更清单时的备份在该配置的 `.dsh-console/backup/`；宿主 `cordis.patch.yml` 的停用规则由 DSH 管理。官方内置和仍被其他包依赖的插件受卸载保护；插件台不会替用户批准构建脚本或写入发布冷却例外。遇到 Windows 拦截，先看保护历史记录，不关闭防护。

## 工作台

顶栏切配置，左侧切页面；主页面共用边距和宽度。折叠导航、切页与选中状态都有短过渡；减少动效时不播放。插件库按当前配置显示更新概览，安装、检查更新、搜索与批量操作仍在工作台。点插件看详情和截图；加载顺序显示实际配置刻度。动效遵循系统和应用的减少动效设置。

## 开发与验收

使用 Node.js 24 和 `package.json` 的 `packageManager` 所固定的 pnpm 版本：

```powershell
pnpm install --frozen-lockfile
pnpm check
pnpm dev
```

`pnpm check` 跑测试、类型检查和源码构建，不生成安装包。只在有发包需要的 Windows x64 机器上运行 `pnpm dist`；只要解包目录用 `pnpm dist:dir`。Electron 45 首次直接打包前可先跑 `pnpm exec install-electron` 下载运行文件。打包命令会从锁定依赖准备并验证插件台备用 pnpm，无需手工复制。

- [本次界面改版与验收](docs/workbench-layout.md)
- [启动诊断、耗时与故障隔离](docs/startup-review.md)
- [不变量核对与属性回归](docs/invariant-review.md)
- [市场已安装搜索基准](docs/market-search-bench.md)
- [Windows 实机验收与性能采样](docs/windows-smoke.md)
- [上轮打磨的实测与发布边界](docs/polish-audit.md)
