# agy-monitor-zh

[English](README.en.md)

面向 **Google Antigravity** 的轻量纯功能监控与零侵入中文汉化插件（[MAL-1.0](LICENSE) 协议，不修改安装目录 ASAR 文件，仅通过 `--remote-debugging-port` + 本地 sidecar 运行）。

## 核心功能

- **零侵入全界面汉化**：通过 CDP 运行时注入 `MutationObserver` DOM 汉化器，合并 [`Antigravity-Chinese-Localization`](https://github.com/antigravity-cn-community/Antigravity-Chinese-Localization) 2.39.0 词库与 [`antigravity-langpack`](https://github.com/CHANPAJN/antigravity-langpack) 基础词典（共 6770 条，默认开启，可在侧栏设置随时开关并无损还原英文；自动跳过代码块、编辑器、终端与对话正文）。
- **实时上下文与缓存命中**：在输入框底部胶囊显示当前上下文占用、4 类 Token 占比与缓存命中率。
- **5 小时 + 周配额与倒计时**：显示配额剩余百分比与重置倒计时。
- **生成速率（tok/s）**：展示最近请求与会话加权均值速率。
- **Token 热力图与模型占比**：侧边栏与底部胶囊统计每日/每周用量热力图及各模型占比。
- **思考强度滑块**：增强模型选择器，支持直接在输入栏调节推理/思考强度。
- **错误分类与重试统计估计**：请求失败或重试时给出分类原因与重试等待提示。
- **思考链翻译（可选，默认关闭）**：按需翻译对话中的思考块内容，默认关闭不发请求。
- **Token 体检与省流控制**：在侧边栏提供只读无锁四色账单分析（Fresh / Cache / Thinking / Output）、7 大浪费红灯审计、MCP/Rules/Plugins 开关控制及付费额度保护锁。
- **纯功能精简**：已移除桌面桌宠、输入宠、启动面板、背景壁纸等装饰模块；右侧时间轴刻度线默认关闭（与官方左侧原生刻度重复）。

## 安装与使用

### 前置条件

启动 Antigravity 时需开启本地调试端口参数：

```text
--remote-debugging-port=0
```

（Windows 可在桌面/开始菜单快捷方式目标末尾追加该参数，或安装后在插件侧栏一键修复快捷方式。）

### Windows 安装

```bat
git clone https://github.com/Ag2OY2O/agy-monitor-zh.git
cd agy-monitor-zh
install.bat
```

### macOS / Linux 安装

```bash
git clone https://github.com/Ag2OY2O/agy-monitor-zh.git
cd agy-monitor-zh
./install.sh
```

安装完成后，在 Antigravity 的 **Plugins** 面板中启用 **`agy-monitor-zh`** 即可。

## 测试

```bash
node --test test/*.test.mjs
```

## 许可证与上游开源致谢

本项目采用 [MisAnthropic License 1.0 (MAL-1.0)](LICENSE) 开源（第三方组件原 MIT 版权声明保留于 [`agy-monitor-zh/THIRD-PARTY-NOTICES.md`](agy-monitor-zh/THIRD-PARTY-NOTICES.md)）。

本项目基于以下 MIT 开源项目整合与精简重构：

- [`Lumidarin/agy-capsule`](https://github.com/Lumidarin/agy-capsule) — 监控采集、配额调度、热力图与滑块核心
- [`antigravity-cn-community/Antigravity-Chinese-Localization`](https://github.com/antigravity-cn-community/Antigravity-Chinese-Localization) — 2.39.0 纯 MIT 中文词库（`export:i18n`）
- [`CHANPAJN/antigravity-langpack`](https://github.com/CHANPAJN/antigravity-langpack) — 零侵入运行时 DOM 汉化引擎
- [`WhiteBr1ck/agy-powertools`](https://github.com/WhiteBr1ck/agy-powertools) — 可选思考链翻译模块
