# 启动诊断

入口：插件库 → 启动诊断。工具不执行插件代码、不重启 DSH、不改现用配置。

- **加载验收**：用「打开启动报告」选 DSH 生成的 `startup-….log`（通常在 DSH 数据目录的 `logs` 下，失败提示中会给出位置）。只有可识别且配置名称一致的报告才显示；无记录、未决状态和矛盾记录都不作成功判定。即使某项在失败日志中显示为 active，也只表示失败时该项曾处于活跃状态，不代表整次启动成功。报告原文、堆栈和路径不传给界面。
- **启动耗时排行**：仅排名已加载、确有逐插件毫秒数据的条目。常规 DSH 日志并不带这份数据，没有就显示暂无。应用没有自动注入宿主或自带耗时采集器。
- **上次成功启动**：亲自确认当前配置启动正常后，勾选并记录。日后可以比较新增、移除、版本和启停变化；如果记录前配置被换掉或已发生变化，会要求重新核对。基线按实际目录隔离，只存插件台用户数据目录；不是恢复点。
- **故障隔离**：在另行准备的测试配置按生成的顺序组合试用，反馈是否复现。绝不替用户自动改动现用配置或运行插件；内置和受保护项保留。组合可能交互，结果只作为排查线索。

参考：[DSH 官方 CLI 启动诊断说明](https://github.com/deepseek-ai/deepseek-harness/blob/master/apps/cli/reference/README.md#startup-diagnostics)。

## 实测 JSON 兼容格式

如果有可测逐插件启动耗时的外部工具，导出同一会话的测量结果为这个结构，再从「打开启动报告」导入。下面数值仅是格式示例，不是 DSH 的测量值。

```json
{
  "schema": "dsh-plugin-startup-evidence/v1",
  "session": {
    "id": "example-run",
    "profile": "desktop",
    "observedAt": "2026-12-09T10:00:00.000Z",
    "complete": true
  },
  "plugins": [
    { "name": "example-plugin", "status": "loaded", "durationMs": 12.4 },
    { "name": "another-example", "status": "unknown", "durationMs": null }
  ]
}
```

包名应唯一；状态仅允许 `loaded`、`failed` 或 `unknown`。没有数据请用 `null`，勿填 0 代替缺测。导入的报告是历史证据，不等于验证当前正在运行的宿主，也不会自动更新成功基线。
