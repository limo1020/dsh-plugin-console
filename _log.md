# _log

## 2026-11-05 AstrBot 插件「我会永远陪着你」加载失败修复

**现象**：AstrBot 桌面版 v4.29.4（数据目录 `C:\Users\YBY\.astrbot`）插件面板报「加载失败插件 (1)」，
插件 `astrbot_plugin_private_companion`（我会永远陪着你 6.5.6，作者 menglimi）错误文案：
`A core dependency version protection conflict was detected. Conflict details: Pillow<13 and >=10 vs (constraint) pillow==13.0.0.`

**根因链**
1. 插件 `requirements.txt` 写 `Pillow>=10,<13`，而 AstrBot core 把 pillow 钉在 `13.0.0`
   （`backend/app/requirements.txt:28` 为 `pillow>=11.2.1`，实装 13.0.0；`backend/app/runtime-core-lock.json` 再钉一次）。
2. AstrBot 安装插件依赖时会自动生成 constraints 文件并传 `-c`（`utils/core_constraints.py:96` + `utils/desktop_core_lock.py`），
   于是 pip 看到 `Pillow<13` ∩ `pillow==13.0.0` = 空集 → `ResolutionImpossible`（backend.log:423-439）。
3. `pip_installer.py:436` 凭输出里的 `(constraint)` 判定为核心冲突 → 抛 `DependencyConflictError` → 插件判为加载失败。
   该约束受「核心依赖版本保护」，`bypass_core_constraints` 只有更新 AstrBot 自身时才置 True。

**修复（本地已执行）**
1. 改插件 `requirements.txt`：`Pillow>=10,<13` → `Pillow>=10,<14`。
   备份：`...\astrbot_plugin_private_companion\requirements.txt.bak_20261105_115934`。
   兼容性依据：插件全仓仅用 `Image` / `ImageOps` / `ImageSequence`
   （private_image.py:750/808/1625/2145、qzone_media.py:103、reaction_asset_library.py:384/855、page_api.py:368-369），
   无 `Image.ANTIALIAS` / `textsize` / `getsize` / `Image.Resampling` 之类新版移除 API；且 Pillow 缺失时插件本就优雅降级。
2. 登录 WebUI（`astrbot` / 面板密码）→ `POST /api/v1/plugins/failed/<id>/reload`
   → AstrBot 只装缺失件 `['chinese-calendar','lunarcalendar']`（pillow 已满足），
   实装 chinese-calendar 1.11.0、LunarCalendar 0.0.9、ephem 4.2.1、python-dateutil 3.0.0、pytz 2026.6、six 1.17.0、tzdata 2026.6
   到 `C:\Users\YBY\.astrbot\data\site-packages`；插件随后正常加载，注册 157 个 handler、llm tool、`/陪伴`、`/陪伴群` 指令与陪伴面板页面。
3. 自愈脚本：`D:\项目\DSH\deepseekharness插件台\fix_astrbot_companion_pillow.ps1`
   （幂等：改约束 + 依次试 failed/reload 与普通 /plugins/reload）。

**踩坑**
- 桌面版 API 前缀是 `/api/v1`（`dashboard/api/router.py:34`），不是 `/api`；`/api/plugins/...` 只会返回 405/404。
- 插件已正常加载后不在 failed 列表，`/plugins/failed/<id>/reload` 返回 `error - 重载失败`，属预期；
  常规重载端点 `POST /api/v1/plugins/reload` 的 body 字段是 **`plugin_id`**（传 `name` 会 422）。
- WebUI 登录返回 `data.token`；脚本在 PowerShell 7（pwsh）下才能用 `-SkipHttpErrorCheck`，Windows PowerShell 5.1 不支持。

**遗留（非本次故障）**
- 插件告警 `[Token预算] 无法解析默认对话 Provider`：尚未在 AstrBot 配置默认对话模型 Provider，不影响加载。
- 插件升级（6.5.6 → 新版）会覆盖 `requirements.txt`，同一报错复发时重跑自愈脚本即可；也可向作者反馈把上限放到 `Pillow<14`。

---

## 2026-11-05 双插件能力研究 + 拟人化配置（private_companion 6.5.6 / memory_companion 1.10.5）

**任务**：研究 `astrbot_plugin_private_companion`（我会永远陪着你）与 `astrbot_plugin_memory_companion`（我会牢牢记住你）的能力，并把能增强拟人化的配置项配好。

**能力结构**
- private_companion：60+ 配置分组 / 1700+ 项。核心簇 = 主动触达（频率曲线、连发、挤占排队、冷群唤醒、插话）、拟人状态机（健康/饥饿/被动状态、休息闸门、繁忙闸门、六阶段周期）、情绪关系（意图情绪、关系状态机、边界惩罚、自审、智能闭嘴、情节记忆）、消息手感（防抖/语义防抖/智能收口）、表达学习、生活化（日程/日记/梦境/天气/黄历/世界观/QQ 状态）、拟人动作（戳一戳/表情/生图/识屏/TTS）、群聊人格、创作成长。
- memory_companion：23 分组 / 207 项。捕获 → 画像 → 总结 → 检索 → 注入 → 连续对话 → 核心记忆 → 上下文编排 → 与陪伴插件 bridge 协同 → 知识图谱 → 衰减/审计/迁移。

**配置写入通路（关键机制）**
- 插件 `helpers.py:1092 _flat_get(config,key,default)` **先递归所有分组子节点**，找不到才回退顶层 legacy 扁平键；
  `helpers.py:1122 _set_into_config` 会**分组键与顶层 legacy 键双写**。
  ⇒ 手工改配置必须「分组 + 顶层同名键都写」，改完 `POST /api/v1/plugins/reload`（body `{"plugin_id": ...}`）让插件重读。
- 副作用观察：重载时插件执行「旧版扁平配置迁移到新版分组配置」并回写文件，**凡 schema 里没有顶层 legacy 定义的键，
  顶层镜像会被重置回默认值 False，分组值保留 True**。运行时以分组值为准（日志已实证：`六阶段周期策略首次启用`），无功能影响。
- AstrBot 插件配置 API（页面保存走框架侧）不存在独立 `/config/save` 路由；命令侧写值入口 `admin_config_command.py:63 apply_config_value`、
  `command_handlers.py:2500`、`page_api.py:24940 _apply_config_value`。

**本次改写（共 97 处，两个 config 文件）**
- private：31 个拟人化开关 `false→true`（休息回复闸门/繁忙闸门/六阶段周期/生理期模拟/驱力-诱因-唤醒/马斯洛需求/表情表达/主动+被动戳一戳/连发/挤占排队/群聊 11 项/世界观/黄历/关系内容尺度/QQ 自定义短状态等），
  8 个「需 Provider」开关同时打开（智能收口、模型复核情绪、私下创作、日程细节强化、逐案复盘、强化梦境、角色贴合校准+自主调参），
  数值 3 项：`humanized_state_intensity` 50→65、`rest_reply_probability` 18→22、`model_assignment_config.enable_llm_streaming` false→true。
- memory：`private_companion_bridge.cross_window_emotional_continuity_enabled` false→true（跨窗口情绪连续性）、
  `memory_injection.top_k` 6→8、`memory_injection.max_chars` 1800→2200、`conversation_memory_advanced.recent_events_for_followup` 12→16。

**工具（可复用）**
- `scripts/pick_keys.py` 裸 key 名 → schema 路径/类型/默认值 + 当前值（识别 SCHEMA_DUP / NOT_FOUND）
- `scripts/cfg_apply.py` 按裸 key 名「所有出现位置」或点分路径写值；自动备份、保留 UTF-8 BOM、缩进 4
- `scripts/schema_probe.py`（overview/flat/find/node）、`scripts/cfg_probe.py`（dump/show/set/unset）、`scripts/diff_probe.py`（对照表/offs/brief/bools）、`scripts/probe_providers.py`
- 数据产物：`out\private_schema_flat.tsv`、`out\private_cfg_flat_after.tsv`、`out\keys_verified.tsv`、`out\remaining_offs.txt`
- 报告：`插件能力与拟人化配置报告.md`

**踩坑**
- 读写插件配置必须按 UTF-8 **BOM**（`utf-8-sig`）处理，否则 `json.decoder.JSONDecodeError: Unexpected UTF-8 BOM`。
- PowerShell 里 `$pid` 是只读自动变量，循环变量别用 `$pid`（用 `$pluginId`）。
- `cfg_apply.py` 点分路径分支要用「末段键名」取值/赋值，用整条点分串会 `KeyError`。

**遗留 / 下一步**
- **`cmd_config.json` 里 providers = 0 个**：所有 AI 生成类能力空转（主动消息、情绪判定、智能收口、复盘、记忆总结/事实抽取）。
  需在 WebUI「服务提供商」新增并启用一个对话模型（DeepSeek / OpenAI 兼容等），B 组 8 个开关无需再动即自动生效。
- 需外部凭据/硬件的拟人化项（TTS、识屏、生图、联网搜索、天气 key、QQ 空间 cookie、摄像头/蓝牙、向量模型）保持关闭，键名清单见报告第四节。
- 插件升级会覆盖 `requirements.txt` 与配置默认值，升级后需重跑自愈脚本并复查本报告第二节开关。
