# DSH 插件台

面向 Windows 的 DeepSeek Harness（DSH）插件管理工具。集中查看各个配置的已安装插件，浏览插件市场，检查更新，并管理重启后的加载状态。

[下载 Windows x64 安装包](https://github.com/limo1020/dsh-plugin-console/releases/latest)

## 界面预览

**插件库 · 浅色**  
![浅色插件库，左侧为导航，中间为插件列表，右侧为插件详情](docs/screenshots/plugin-library-light.png)

**插件库 · 深色**  
![深色主题下的插件库和插件详情](docs/screenshots/plugin-library-dark.png)

**插件市场**  
![插件市场的搜索栏、分类、排序和插件卡片](docs/screenshots/plugin-market.png)

**字体与实时预览**  
![字体页左侧选择字体，右侧预览正文、代码和终端](docs/screenshots/font-settings.png)

截图使用独立的示例配置。

## 快速开始

1. 运行 Releases 中的 `DSH-Plugin-Console-<版本>-setup.exe`。新安装默认使用浅色，可在「环境与设置 → 外观」切换深色或跟随系统。
2. 插件台会自动查找 DSH 的数据与安装目录。用窗口右上角的配置选择器切换 profile。首次使用 DSH 时，请先启动一次 DSH 以创建配置。
3. 启动后会自动检查当前配置的插件更新。进度条会显示已检查数量。选中单个、多个或点击「更新全部」，确认后即可查看更新阶段和依赖处理进度。
4. 插件库的「重启后加载」用实心格标出已安装且会加载的插件，点击方格可打开对应详情。改完加载配置后，重启 DSH 生效。

## 功能

- **插件管理**。查看实际版本、来源与加载状态。更新、启用、停用和卸载支持批量操作。卸载时直接确认，官方内置和被其他包依赖的插件受保护。
- **安装与迁移**。支持 npm、GitHub、tarball 和 `link:` 本地目录。导出清单可迁移到其他配置，导入前可预览待安装的条目，安装时保留 npm 版本约束、别名和加载状态。本地源码搬移后可从插件详情重新链接。
- **插件市场**。随程序提供首屏和完整目录，离线也能浏览、搜索和筛选。联网时在后台刷新目录，插件详情里的 README 截图下载后逐张显示，重新打开时可直接读取已缓存的图片。
- **环境检测**。从数据目录、注册表、运行中进程及快捷方式等位置查找 DSH。使用已有的 DSH 配置时，插件台可以用自带运行时处理依赖，无需单独安装系统 Node.js 或 pnpm。
- **网络与日志**。配置代理后优先使用代理，连接或转发失败时可自动回退到直连。「运行日志」可查看环境检测结果、网络路由、失败原因和依赖处理输出。
- **字体设置**。分别设置 DSH 的正文、代码、终端字体和插件台的界面、等宽字体。选择字体后即可在同页实时预览，确认后再应用。

## 工作方式

插件台读取 `DSH_HOME/profiles/<profile>/package.json` 的 `dependencies` 和 `dsh.profile.bundles`，并从 `node_modules` 确认真实版本。写入前会将清单备份到该配置的 `.dsh-console/backup/`。`cordis.patch.yml` 中的外部停用规则会显示在插件详情里，仍由 DSH 的补丁配置管理。

## 开发

在 Windows x64 上使用 Node.js 22.12+ 和 pnpm。

```powershell
pnpm install --frozen-lockfile
pnpm dev
pnpm typecheck
pnpm dist
```

安装包产出到 `release/`。只需解包目录时运行 `pnpm dist:dir`。
