# Gamanga 插件仓库（gamanga-plugins）

Gamanga 桌面端的可选外部 JS 源插件仓库，与主程序仓库物理隔离，支持 SHA-256 校验与在线更新。本仓库内的插件统一使用 **`G-` 前缀**（`key` 由宿主归一化为小写 `g-*`，UI 名称展示为 `G-*`）。

> [!NOTE]
> **个人自用说明**：本仓库**并非 Gamanga 官方插件仓库**，仅为个人自用与插件开发示例分享，**不承诺持续或实时跟进目标站点改版**。  
> 如遇插件失效、更新不及时或缺少所需站点，建议自行 fork 修改、使用下方内置的 **`gamanga-plugin-dev` Agent Skill** 借助 AI 自主编写/修复插件，或订阅其他兼容插件源。  
> 本仓库仅提供插件脚本与开发规范，不托管任何漫画内容；相关版权归各原始站点与作者所有。

## 订阅本仓库

在 Gamanga **「设置 → 扩展 → 插件源 → 从仓库安装」** 中填写以下任一地址：

```text
https://raw.githubusercontent.com/kysl2333/gamanga-plugins/main/index.json
```

或使用 jsDelivr 镜像：

```text
https://cdn.jsdelivr.net/gh/kysl2333/gamanga-plugins@main/index.json
```

## 其他兼容社区仓库参考

以下仓库由独立第三方社区维护，与本仓库及 Gamanga 主程序无隶属关系；其脚本可用性、更新频率与内容合规性由对应维护者与使用者自行承担。

- **[Souitou-iop/venerax-configs-enhanced](https://github.com/Souitou-iop/venerax-configs-enhanced)**（第三方社区维护，更新频率较高）：
  ```text
  https://raw.githubusercontent.com/Souitou-iop/venerax-configs-enhanced/main/index.json
  ```
  jsDelivr 镜像：
  ```text
  https://cdn.jsdelivr.net/gh/Souitou-iop/venerax-configs-enhanced@main/index.json
  ```

## 当前插件列表

| 插件 ID（`key`） | 展示名 | 版本 | 支持能力 |
| --- | --- | --- | --- |
| `g-copymanga` | **G-拷贝漫画** | `4.3.0` | 发现页、搜索、账号登录、章节分组、强制刷新、自定义地址、防封策略 |
| `g-goda` | **G-Goda漫画** | `2.0.0` | 发现页、搜索、章节分组、自定义地址 |
| `g-komiic` | **G-Komiic** | `2.3.0` | 发现页、分类筛选、搜索、账号登录、章节分组、自定义地址 |
| `g-mangabz` | **G-MangaBZ** | `2.0.0` | 发现页、题材筛选、搜索、章节分组、自定义地址 |
| `g-mangadex` | **G-MangaDex** | `1.1.6` | 发现页、多语言与地区筛选、搜索、章节按语言分组、自定义地址 |
| `g-rawkuma` | **G-Rawkuma** | `1.0.0` | 发现页、全库 48 题材中英对照筛选、榜单/完结分类、搜索、原生图尺寸透传、自定义地址 |
| `g-hitomi` | **G-Hitomi** | `1.0.0` | NSFW · 发现页、多语言与类型筛选、搜索、自定义地址 |
| `g-jmcomic` | **G-禁漫天堂** | `1.0.1` | NSFW · 发现页、榜单与分类筛选、搜索、章节分组、自定义地址 |
| `g-nhentai` | **G-nhentai** | `1.0.1` | NSFW · 发现页、语言与榜单筛选、搜索、自定义地址 |
| `g-wnacg` | **G-紳士漫畫** | `1.0.1` | NSFW · 发现页、分类筛选、搜索、自定义地址 |

## 使用 AI 编写自定义插件（Agent Skill）

仓库内置符合 [Agent Skills](https://agentskills.io) 规范的 **`gamanga-plugin-dev`** 技能包，AI 阅读后可自行完成站点分析、架构选型、代码生成与静态校验。

### 方式一：AI 编程工具一键安装（推荐）

支持 Claude Code、Codex、Cursor、Antigravity 等兼容 Agent Skills 的工具：

```bash
npx skills add kysl2333/gamanga-plugins
```

安装后直接告诉 AI 使用 `gamanga-plugin-dev` 技能为目标站点编写或调试插件即可。

### 方式二：网页版 AI / 手动投喂

将以下文件（或对应的 GitHub Raw 链接）提供给 AI 即可开始编写，无需手动粘贴现有脚本源码：

- [skills/gamanga-plugin-dev/SKILL.md](skills/gamanga-plugin-dev/SKILL.md)（标准开发流程、选型决策与避坑清单）
- [PLUGIN-SDK.md](PLUGIN-SDK.md)（完整运行时 API 规范与最小骨架）

## 目录结构

```text
gamanga-plugins/
├── index.json                        # 兼容 Gamanga 的仓库索引（由 tools/build_index.py 生成）
├── scripts/
│   ├── g-copymanga.js                # G-拷贝漫画
│   ├── g-goda.js                     # G-Goda漫画
│   ├── g-hitomi.js                   # G-Hitomi
│   ├── g-jmcomic.js                  # G-禁漫天堂
│   ├── g-komiic.js                   # G-Komiic
│   ├── g-mangabz.js                  # G-MangaBZ
│   ├── g-mangadex.js                 # G-MangaDex
│   ├── g-nhentai.js                  # G-nhentai
│   ├── g-rawkuma.js                  # G-Rawkuma
│   └── g-wnacg.js                    # G-紳士漫畫
├── skills/
│   └── gamanga-plugin-dev/           # 跨工具 Agent Skill（支持 npx skills add）
│       ├── SKILL.md
│       ├── assets/template-source.js
│       ├── references/plugin-sdk.md
│       └── scripts/validate_plugin.py
├── tools/
│   └── build_index.py                # 静态规范检查与 index.json 生成器
├── PLUGIN-SDK.md                     # Gamanga 原生插件开发规范
└── README.md
```

## 本地开发与校验

1. 新增或编辑 `scripts/<plugin>.js`。
2. 在 Gamanga **「设置 → 扩展 → 插件源」** 中通过 **「从本地文件导入」** 热加载测试。
3. 提交前生成并校验索引：
   ```bash
   python -B tools/build_index.py
   python -B tools/build_index.py --check
   ```
