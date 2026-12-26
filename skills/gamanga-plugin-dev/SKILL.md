---
name: gamanga-plugin-dev
description: Build, migrate, or debug Gamanga desktop native JavaScript comic source plugins (ComicSource, QuickJS-NG, discover.tabs, capabilities, account, image hooks). Use when a user asks to write, adapt, optimize, or troubleshoot a Gamanga manga/comic plugin for any website.
compatibility: Gamanga desktop v2 plugin runtime (QuickJS-NG + optional JCEF). Optional Node.js and Python 3 for local syntax and static validation.
metadata:
  author: kysl2333
  version: "1.0.0"
---

# Gamanga 原生插件开发技能（gamanga-plugin-dev）

用于为 **Gamanga** 桌面端从零编写、迁移或排查单文件 `.js` 漫画源插件，充分发挥 QuickJS-NG 运行时与宿主原生能力。

## 目标与安全红线

- 产出符合 Gamanga 原生契约的单文件 `.js` 插件（定义继承 `ComicSource` 的类，无需手动 `export`）。
- 仅允许返回 `http://` 或 `https://` 媒体地址；宿主会拦截 `file://`、内网 IP 与本地路径。
- **严禁**绕过 CAPTCHA 或人机验证：遇限制页立即调用 `Guard.report(kind, retryAfterSec)` 并抛可读中文错误，提示用户在可见浏览器确认。
- **严禁**使用 `eval()`、`new Function()`、硬编码个人账号/Cookie/`Bearer` Token 或本地绝对路径。

## 标准开发工作流

### 1. 调研目标站点

先分析用户提供的 URL、页面 HTML 或接口抓包，确认以下事实：
1. 数据来源形态：
   - **静态 HTML**：适合 `Network.get` + `new HtmlDocument(html)`。
   - **JSON / GraphQL API**：适合 `Network.get` / `Network.post`（原生 Rust `wreq`，支持 `Promise.all` 并发）。
   - **强客户端渲染 / 会话依赖**：需启用 `capabilities.requiresBrowser = true` 并配合 `Browser.eval` 与 `navPacer`。
2. 认证与图片加载要求：
   - 是否需要登录（优先网页登录 `account.loginWithWebview`，其次密码或 Cookie 登录）。
   - 封面和正文图是否需要 `Referer`、动态请求头、响应解密或像素分片还原。
   - 正文接口是否已返回图片原生像素尺寸 `width`/`height`。

### 2. 架构选型决策树

- 优先走纯 **`Network`** 路径（低内存、高并发、免启动 Chromium）。
- 仅在纯 HTTP 无法获取数据或依赖真实浏览器会话时，才开启 `capabilities.requiresBrowser = true`：
  - 配置合理的 `browserAllowedDomains` 与 `navPacer`（避免短时间连续跳转）。
  - 优先在浏览器侧复用页面会话（`reusePage`），并尽量将静态列表/封面交回纯 HTTP。

### 3. 起手模板与按需查阅

- 以本技能包内的 [assets/template-source.js](assets/template-source.js) 为起手骨架。
- 需要查询完整字段与全局 API 契约时，按需读取 [references/plugin-sdk.md](references/plugin-sdk.md)。
- 若当前工作区就是 `gamanga-plugins` 仓库，**仅按需**只读 `scripts/` 中架构最相近的一个现有插件作为参考，不要一次读完所有脚本。

### 4. 核心实现与性能最佳实践

- **原生元信息与可变域名**：填好 `name`、`key`（小写 `[a-z0-9_-]`）、`version`（SemVer 2.0.0）、`minAppVersion` 与真实站点根地址 `url`；所有请求统一经 `this.loadSetting("baseUrl")` 读取用户自定义地址回退至 `this.url`。
- **原生发现页与刷新穿透**：优先实现 `discover.tabs`（支持 `featured` / `row` / `grid` 布局与 `filters`）；实现 `comic.loadInfo(id, forceRefresh)` 并在 `forceRefresh === true` 时穿透内存缓存。
- **封面性能（关键）**：若封面图仅需附加 `Referer: <origin>/`，直接设置 `capabilities.coverRefererRequired = true`，**不要**定义无意义的 `onThumbnailLoad`，避免列表几十张封面排队占用 QuickJS 单线程锁。
- **单页图片原生尺寸与请求头**：在 `loadEp` 中，若站点 API 已提供图片像素尺寸，返回 `{ url, width, height, referer?, headers? }`（`1..65536` 正整数成对透传），可消除条漫占位跳动。
- **章节分组与排序**：宿主不会猜测乱序目录；站点返回乱序或混合卷/话/番外时，在 `loadInfo` 内按组与数字顺序排好，返回 `{ id, name, group }` 数组（单话无目录漫画返回 `chapters: null`）。
- **`Browser.eval` 与 Cookie 契约**：
  - `Browser.eval(url, jsExpr, options)` 的 `jsExpr` 在 Chromium 内执行，**严禁**引用外层闭包变量；动态参数一律用 `JSON.stringify(val)` 注入，脚本主体尽量使用 ES5/ES2017 基础语法。
  - `Browser.getCookies(domain, options)` 传入**纯主机名**（不带协议与路径），返回 `{ [name]: value }` 对象。
- **隔离持久化**：使用 `this.loadData` / `this.saveData` / `this.deleteData` 保存插件数据；禁止读写 `__gamanga_` 保留前缀键。

### 5. 本地静态验收

生成或修改插件后依次执行：

```bash
node --check <plugin.js>
python <skill-dir>/scripts/validate_plugin.py <plugin.js>
```

> 若在 Windows 环境下无 `python` 可试 `python3`；无 Node.js 时至少跑 `validate_plugin.py`。  
> 若提交到 `gamanga-plugins` 仓库，额外执行：

```bash
python -B tools/build_index.py
python -B tools/build_index.py --check
```

### 6. 交付与实测指引

交付时简明说明：
1. 插件选用的架构模式（纯 HTTP / API / 浏览器辅助）及支持的模块（发现、搜索、详情、阅读、账号、设置）；
2. 已通过的静态校验命令结果与仍需真机核验的接口点；
3. 导入方式：在 Gamanga **「设置 → 扩展 → 插件源 → 从本地文件导入」** 中选择生成的 `.js` 文件，逐项实测发现页、搜索、详情刷新、阅读加载与（如有）账号登录。

## 常见问题排查速查

| 现象 | 常见原因与修复 |
| --- | --- |
| 发现页封面加载很慢或排队 | 误写了只加 `Referer` 的 `onThumbnailLoad`；删除该函数并设 `coverRefererRequired: true` |
| 条漫首帧滚动跳动 | 未透传图片 `width`/`height`，或宽高超出 `1..65536` / 未成对提供 |
| `Browser.eval` 报变量未定义 | 在脚本字符串里直接引用了外层 JS 变量；改用 `JSON.stringify(...)` 拼接 |
| `Browser.getCookies` 返回空对象 | 误传了完整 `https://...` URL；改为纯主机名 |
| 仓库检测不到更新 | 忘记递增 `version` 或未重新运行 `tools/build_index.py` 更新 `index.json` 的 `sha256` |
| 章节混排或倒序 | 站点返回乱序；在 `loadInfo` 内按 `group` 和数字序号自行排序 |
