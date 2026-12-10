# Google Antigravity Simplified Chinese (zh-CN) Terminology & Style Guide
# Google Antigravity 简体中文（zh-CN）术语表与文案规范

This glossary defines canonical Simplified Chinese translations and typography conventions used across the `zh-CN` UI corpus.
本术语表定义了 `zh-CN` 界面语料库中统一采用的标准译名与排版规范。

## Canonical Terminology / 核心术语对照表

| English Term | Simplified Chinese (`zh-CN`) | Usage Notes / 使用说明 |
| --- | --- | --- |
| `Artifacts` | 产物 | Generated documents, plans, walkthroughs, and visual outputs |
| `Account` | 账户 | User identity, billing, and sign-in account context |
| `Sandbox` | 沙盒 | Isolated execution environment (unified from legacy "沙箱") |
| `Script Jail` | 脚本安全沙箱 | Restricted script execution isolation boundary (distinct from `Sandbox` / 沙盒) |
| `Turbo` / `Turbo mode` | 无限制 / 无限制模式 | Permission preset allowing unrestricted autonomous actions |
| `Agent` | 智能体 | Primary AI agent instance |
| `Subagent` | 子智能体 | Delegated child agent spawned for scoped tasks |
| `Workspace` | 工作区 | Local or remote repository/folder context |
| `Worktree` | 工作树 | Git / JJ linked working tree |
| `Swarm` | Swarm | Multi-agent collaboration feature name (brand preserved in English) |
| `Coordinator` | 协调器 | Lead agent orchestrating a Swarm |
| `Narrator` | 旁白 | Observer member summarizing Swarm board state into Overview |
| `Board` | 看板 | Shared Swarm message feed |
| `Overview` | 概览 | High-level summary view for a Swarm or workspace |
| `AI Credits` | AI 点数 | Usage-based credit units for model overages |
| `Quota` | 配额 | Plan rate-limit / usage allowance |
| `Conversation` | 对话 | Interactive chat session |
| `Turn` | 轮次 | Single conversational or agent execution turn |
| `Skill` | 技能 | Reusable capability package (`SKILL.md`) |
| `Workflow` | 工作流 | Multi-step automated orchestration |
| `Rule` | 规则 | Persistent user or workspace instruction |
| `Google DeepMind` | Google DeepMind | Organization brand name (never translated) |
| `Antigravity` | Antigravity | Product brand name (never translated) |
| `MCP` | MCP | Model Context Protocol acronym (never translated) |

## Punctuation & Spacing Rules / 标点与排版规范

1. **Full-width Chinese punctuation (全角中文标点)**: Use full-width Chinese punctuation (`，`, `。`, `：`, `；`, `？`, `！`, `（`, `）`, `“`, `”`) in Chinese prose and UI sentences. Keep half-width ASCII punctuation inside code identifiers, paths, URLs, slash commands (`/swarm`), and keyboard shortcuts (`Ctrl+Enter`).
2. **CJK / Latin & Digit spacing (中英文与数字混排空格)**: Insert a single ASCII space between CJK characters and adjacent Latin words, acronyms, or Arabic numerals (e.g., `未命名 Swarm`, `可用 AI 点数：1,250`, `3 条动态`, `超过 64 KB`). Do not add extra spaces next to full-width Chinese punctuation (e.g., `旁白（narrator）已停止。`).
3. **Proper nouns & literals (专有名词与字面量保留)**: Preserve product names (`Antigravity`, `Google DeepMind`, `Gemini`, `Claude`, `Swarm`, `Git`, `SSH`), file names (`view.json`, `members.json`), slash commands (`/swarm`, `/btw`), and `@mention` handles verbatim.
4. **Placeholders & ICU MessageFormat (占位符与动态格式)**: Keep ICU parameter names (`{count}`, `{name}`, `{duration}`, `{seq}`) untouched, and adapt Chinese word order naturally rather than concatenating literal word-by-word fragments.
5. **Concise UI voice (简洁自然的界面口吻)**: Prefer clear, concise imperative labels for buttons and menus (e.g., `清除筛选`, `加载更早动态`, `导出 GIF`) and polite, unambiguous phrasing for error and permission prompts.
6. **Ellipsis & second-person tone (省略号与第二人称)**: Mirror the source string's ellipsis style (`...` -> `...`, `…` -> `…`; avoid `……`). Choose “你” or “您” naturally according to sentence tone and context rather than forcing a rigid global replacement.
