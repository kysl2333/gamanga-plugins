# Gamanga 原生插件开发规范（PLUGIN-SDK）

> 本文档面向人类开发者与 AI 编程助手，描述 **Gamanga 原生完全版 JS 源插件** 的真实运行时契约（基于 `gamanga_plugin_core.dll` QuickJS-NG + `bootstrap.js` + `PluginManifestParser.kt` + `JsPluginSourceAdapter.kt`）。  
> Gamanga 向上兼容 Venera 生态协议，但**自制或新写插件建议直接按本规范吃满原生能力**。

---

## 1. 为什么写原生插件，而不是只写 Venera 兼容版？

| 能力维度 | Venera 兼容写法 | Gamanga 原生完全版写法 |
| --- | --- | --- |
| 发现页 | `explore` 数组（固定旧模式） | `discover.tabs`（支持 `featured` / `row` / `grid` 布局、对象 `filters`、游标/页码） |
| 详情强制刷新 | `loadInfo(id)`（无法区分手动刷新） | `loadInfo(id, forceRefresh)`（用户点刷新时穿透内存缓存） |
| 风控与节流 | 无统一机制 | `capabilities.strictGuard` + `navPacer` + `Guard.report(kind, sec)` |
| 浏览器会话 | 无统一限制 | `Browser.eval`（支持 `reusePage`、`lane`、`stableRoundsRequired`）+ `Browser.getCookies` |
| 设置项 | 基础字符串/开关 | `input` / `select` / `multi-select` / `switch` / `callback`（动作按钮）+ `validator` |
| 图片防盗链 | 仅正文图 `onImageLoad` | 同时支持 `onThumbnailLoad`（封面）+ `onImageLoad`（含 `onLoadFailed` 重试、`onResponse` 解密、`modifyImage` 反混淆） |
| 账号登录 | 易被跨站 Cookie 污染 | `account.login` / `loginWithCookies` / `loginWithWebview` + `PluginCookieJar` 隔离持久化 |

---

## 2. 必备元信息（Class 属性）

插件文件为一个 `.js` 脚本，定义一个继承 `ComicSource` 的类（引擎自动探测并实例化，无需手动 `export`）。

```js
class MySource extends ComicSource {
  name = "G-示例漫画";            // 必填：UI 展示名（本仓库统一以 G- 开头）
  key = "g-my_source";          // 必填：全局唯一（宿主归一化为小写；本仓库官方插件统一以 g- 开头）
  version = "1.0.0";            // 必填：SemVer 2.0.0（仓库更新检测依据）
  minAppVersion = "1.0.0";      // 可选：最低宿主版本
  url = "https://example.com";  // 建议填真实站点根地址（不要只填 .js 脚本 URL）
}
```

---

## 3. `capabilities`（全字段速查）

```js
capabilities = {
  requiresBrowser: false,             // 是否强依赖内嵌浏览器 JCEF
  strictGuard: true,                  // 启用严格 Guard 风控熔断
  coverRefererRequired: true,         // 封面是否需要 Referer 防盗链头
  downloadSupported: true,            // 是否允许离线下载
  maxParallelChapters: 2,             // 下载时单源最大并发章节数（风控站建议 1）
  maxParallelPages: 4,                // 下载时单章最大并发页数（风控站建议 2）
  detailAutoRefreshCooldownMs: 300000,// 详情自动刷新冷却毫秒数
  compactPrefetchOnly: false,         // 阅读器仅做紧凑预取（防触发限流）
  matchDomainHints: ["example.com"],  // 识别该源链接/Cookie 的域名白名单
  browserAllowedDomains: ["example.com"], // 允许浏览器探针导航/导 Cookie 的域名
  mangaUrlTemplate: "/comic/{id}",    // 详情页浏览器直达模板
  searchUrlTemplate: "/search?q={keyword}",
  loginUrl: "/login",                 // 相对地址会自动跟随用户自定义 baseUrl
  navPacer: {                         // 浏览器导航节奏器（可防止短时间连跳）
    minIntervalMs: 2200,
    jitterMaxMs: 1000,
    windowMs: 60000,
    maxPerWindow: 12,
  },
  rateLimit: {                        // 可选 HTTP 令牌桶配置（仅支持 api / cover / image；宿主钳位范围：capacity 1..20, refillPerSec 0.2..10, minJitterMs 0..2000, maxJitterMs min..3000）
    api: { capacity: 4, refillPerSec: 1 },
    cover: { capacity: 20, refillPerSec: 10, minJitterMs: 0, maxJitterMs: 0 }, // 静态 CDN 封面建议放宽并发
    image: { capacity: 8, refillPerSec: 5, minJitterMs: 10, maxJitterMs: 30 },
  },
};
```

---

## 4. `settings`（5 种原生控件）

宿主会自动在所有插件设置页顶部提供 `baseUrl`（自定义主站地址），插件通过 **同步方法 `this.loadSetting("baseUrl")`** 读取即可（兼容 `await`）。

支持的控件类型：

- `type: "input"`：单行文本，可选 `validator`（正则字符串或 `RegExp`）。
- `type: "select"`：单选下拉，`options` 支持 `{ value, text }` 或 `{ value, label }` 或 `"val-标签"`。
- `type: "multi-select"`：多选芯片组，`default` 为数组或逗号分隔字符串。
- `type: "switch"`：布尔开关，`default: true/false`。
- `type: "callback"`：动作按钮，`buttonText` + `callback: () => "提示文案"`（返回值会以 Toast/状态提示展示）。

---

## 5. `discover`（原生 Bento 发现页）

推荐使用 `discover.tabs`（最多 32 个标签页，每个标签页最多 12 个 `filters`）：

```js
discover = {
  tabs: [
    {
      id: "home",
      title: "首页精选",
      subtitle: "可选副标题",
      supportsPagination: false,
      load: async () => ({
        sections: [
          {
            id: "hot",
            title: "热门推荐",
            layout: "featured", // "featured" | "row" | "grid"
            comics: [new Comic({ id: "a", title: "书名", cover: "https://...", subTitle: "作者" })],
            viewMore: { page: "search", keyword: "热门" }, // 可选
          },
        ],
        hasMore: false,
        maxPage: 1,
      }),
    },
    {
      id: "library",
      title: "分类浏览",
      supportsPagination: true,
      filters: [
        {
          key: "sort",
          label: "排序",
          default: "hot",
          options: [
            { value: "hot", label: "人气" },
            { value: "new", label: "最新" },
          ],
        },
        {
          key: "tags",
          label: "题材",
          type: "multi-select", // 可选，默认为单选；多选时 load(page, filters) 中 filters.tags 为 string[]
          default: [],          // 可选，默认选中的 value 数组
          options: [
            { value: "action", label: "动作 / Action" },
            { value: "sci-fi", label: "科幻 / Sci-Fi" },
          ],
        },
      ],
      load: async (page, filters) => ({
        comics: [],
        hasMore: false,
        maxPage: page,
        // 或使用游标分页：next: "cursor_token"（无 load 时可改用 loadNext(cursor, filters)）
      }),
    },
  ],
};
```

> **发现页筛选说明**：单选 `filters[key]` 传入 `string`，多选（`type: "multi-select"` 或 `multiSelect: true`）传入 `string[]`；若多选组内包含 `value: ""` 选项（如“全部”），宿主会在点击时自动清空已选并视为空数组高亮。当任意筛选项偏离默认值时，宿主会自动在筛选栏下方提供「重置筛选」按钮，插件无需自行实现。

---

## 6. `search` 与 `comic`

### 6.1 搜索
```js
search = {
  // optionList 控件支持 type: "select" | "multi-select" | "dropdown"
  // options 同时支持 { value, label }（推荐，含连字符如 Sci-Fi / 中英对照不误切）与旧版 "value-标签" 字符串
  // optionList: [{ label: "排序", type: "select", options: [{ value: "hot", label: "热度 / Hot" }], default: "hot" }],
  load: async (keyword, options, page) => {
    return { comics: [], hasMore: false, maxPage: 1 };
  },
};
```

### 6.2 详情与章节（`forceRefresh` 原生透传）
```js
comic = {
  loadInfo: async (id, forceRefresh) => {
    if (!forceRefresh) {
      // 可读内存缓存
    }
    return new ComicDetails({
      id,
      title: "书名",
      cover: "https://...",
      author: "作者",
      status: "连载中",
      description: "简介",
      tags: ["热血"],
      // 推荐数组形态，显式带 group 方便卷/话/番外分组：
      chapters: [
        { id: "v1", name: "第1卷", group: "单行本" },
        { id: "c1", name: "第1话", group: "连载" },
      ],
      // 也兼容对象形态：{ "单行本": { "v1": "第1卷" } } 或 null（单话无目录漫画）
    });
  },
  loadEp: async (comicId, epId) => {
    // 若 chapters 为 null，宿主会传入 epId === null
    return { images: ["https://cdn.example.com/1.jpg"] };
  },
  onThumbnailLoad: async (url) => new ImageLoadingConfig({
    url,
    headers: { Referer: "https://example.com/" },
  }),
  onImageLoad: async (url, comicId, epId) => new ImageLoadingConfig({
    url,
    headers: { Referer: "https://example.com/" },
    // 可选：失败单次回退
    onLoadFailed: () => new ImageLoadingConfig({ url, headers: { Referer: "https://backup.example.com/" } }),
    // 可选：二进制响应解密
    // onResponse: async (arrayBuffer) => arrayBuffer,
    // 可选：分片图还原（宿主仅在字符串脚本形态下注入 Image，请返回定义 function modifyImage(image) 的字符串）
    // modifyImage: "function modifyImage(image) { return image; }",
  }),
};
```

> **封面加载性能提示**：如果封面图只需要附加 `Referer: <origin>/`（无需动态改写 URL 或响应体解密），**不要**定义 `onThumbnailLoad`，直接设置 `capabilities.coverRefererRequired = true`。宿主会在 `CoverCache` 中零开销直接附带 `Referer`，避免发现列表几十张封面排队占用 QuickJS 单线程互斥锁。
>
> **封面限流与 HTTP 429 避坑**：若封面图床存在严格 IP 级突发限流（如连续下拉发现页返回 `HTTP 429`），应在 `capabilities.rateLimit.cover` 显式调低突发容量与速率（如 `capacity: 3, refillPerSec: 2, minJitterMs: 30, maxJitterMs: 100`），列表优先返回轻量缩略图（如 `256px`）并控制单页条数（如 `18~24`）。宿主已在图片/封面链路内置按域名共享的 `429` 冷却窗口与遵循 `Retry-After` 的单次礼貌退避重试，发现页封面由 `CoverCache` 单次落盘且失败不再二次回落请求。  
> **单页图片头与原生宽高透传**：`loadEp` 的 `images` 数组除纯 URL 字符串外，还支持 `{ url, width, height, referer, headers }` 对象形态（如动态签名头或章节级 `Referer`），宿主会直接采纳并在 `onImageLoad` 阶段合并。当目标站点 API 已返回图片原始像素尺寸时，建议透传正整数 `width` 与 `height`（宿主对 `1..65536` 做成对校验，无效值成对置 `0`），可让条漫首帧精准占位并消除滚动跳动。  
> **章节排序提示**：宿主不会替你猜测乱序站点（例如「最新话置顶 + 其余正序」）。如果站点返回顺序混乱，应在插件 `loadInfo` 内按卷/话/番外与数字编号排好再返回。  
> **话/卷命名提示**：宿主会根据章节名中的单位标识自动区分「话」与「卷」；当单话接口同时返回所属单行本卷号（如 `volume` + `chapter`）时，**不要**在单话名前拼接 `Vol.N` / `第N卷` 前缀（例如 `Vol.1 Ch.1` 会被宿主归类到「卷」），仅对无话号的纯单行本条目使用卷前缀。

---

## 7. `account`（标准账号登录）

支持三种模式（可按需组合）：
1. **网页登录（推荐用于风控站）**：`loginWithWebview: { url: "/login", checkStatus: async (url, title) => boolean, onLoginSuccess: async () => {} }`
2. **账号密码登录**：`login: async (account, pwd) => boolean`（异常信息里的密码会自动脱敏）
3. **Cookie 登录**：`loginWithCookies: { fields: ["session"], validate: async (values) => boolean }`
4. **退出登录**：`logout: async () => {}`

> `this.loadData(key)` / `this.saveData(key, value)` / `this.deleteData(key)` 为同步方法，底层按插件隔离持久化。**不要**读写 `__gamanga_` 保留前缀键。

---

## 8. 全局运行时 API 速查

| 全局对象 | 常用方法 | 说明 |
| --- | --- | --- |
| `Network` | `get(url, headers)` / `post(url, headers, body)` / `fetchBytes(method, url, headers, data)` / `sendRequest(method, url, headers, body)` / `setCookies(url, cookies)` / `getCookies(url)` / `deleteCookies(url)` | 原生 Rust `wreq`（BoringSSL TLS 指纹）+ 自动 SSRF 防护，支持 `Promise.all` 并发 |
| `Browser` | `eval(url, jsExpr, options)` / `open(url, options)` / `getCookies(domain, options)` | 需声明 `capabilities.requiresBrowser = true`；`getCookies` 传入纯主机名并返回 `{ [name]: value }` 对象（非数组）。`options` 支持 `timeoutMs` / `settleMs` / `stableRoundsRequired` / `evaluateOnce` / `lane` / `reusePage` |
| `Guard` | `report(kind, retryAfterSec)` | 上报风控（如 `"short"` / `"long"`）触发宿主熔断冷却 |
| `Convert` | `encodeUtf8`/`decodeUtf8`/`encodeGbk`/`decodeGbk`/`encodeBase64`/`decodeBase64`/`hexEncode`/`hexDecode`/`md5`/`sha1`/`sha256`/`sha512`/`hmac`/`hmacString`/`encryptAesEcb`/`decryptAesEcb`/`encryptAesCbc`/`decryptAesCbc`/`encryptAesCfb`/`decryptAesCfb`/`encryptAesOfb`/`decryptAesOfb`/`decryptRsa`/`gzipCompress`/`gzipDecompress` | 全部走原生 Rust，零额外 JS 库 |
| `HtmlDocument` | `new HtmlDocument(html)`、`querySelector`、`querySelectorAll`（返回元素有 `text` / `attributes`） | 原生 CSS 选择器解析（`HtmlDocument` 本身无 `text` / `attributes`） |
| `Storage` | `get(key)` / `set(key, val)` / `delete(key)` | 异步 KV（与 `this.loadData` 同步缓存语义一致） |
| `UI` | `showMessage(msg)` / `showDialog(...)` | 轻提示/交互弹窗 |

---

## 9. 安全与工程红线（AI 必读）

1. **只允许返回 `http://` 或 `https://` 图片地址**：宿主会强制过滤 `file://`、内网 IP 与本地路径。
2. **禁止在 `Browser.eval` 字符串里引用外层 JS 变量**：页面脚本在 Chromium 里执行，动态参数一律用 `JSON.stringify(val)` 注入，脚本主体尽量使用 ES5/ES2017 基础语法。
3. **禁止绕过反机器人验证码 / CAPTCHA**：检测到限制页立即调用 `Guard.report(...)` 并抛可读中文错误，提示用户在可见浏览器确认。
4. **不要在插件里硬编码个人账号、Cookie 或本地绝对路径**。
5. **脚本必须使用 UTF-8 + `LF`（`\n`）换行符，仓库提交前务必运行 `python -B tools/build_index.py` 与 `--check`**，避免本地 Windows `CRLF` 与 GitHub `.gitattributes` 归一化后的 `LF` 不一致导致用户安装时报 `SHA-256 校验失败`。
6. **实证式页面与筛选器映射（严禁盲猜）**：
   - HTML 站点须实读筛选区 `<a href>` / `<select>` / `<form>` 确认真实参数名与合法值；提取列表必须限定在**主列表专属容器**内，严禁对整个 `document` 扫链接（避免轮播/侧栏推荐覆盖真实筛选结果）。
   - GraphQL / JSON API 站点须核实真实 Schema（含 Non-Null `!` 约束与实际生效枚举），不得凭猜测声明类型或选项。
   - 榜单/分类/分页优先直接拼接目标 URL，仅在无 URL 变化的纯前端交互下才使用 DOM 点击。
   - 提取卡片图片时优先读取 lazyload 属性（`data-src` / `data-original` / `src`），跳过 `data:` / `blob:` 与静态占位图路径。
   - 对每个带 `filters` 的 Tab 抽测至少 2 个不同选项，确认接口无报错且返回条目真实不同；被服务端忽略的选项应删除或替换为真正生效的参数。

---

## 10. 最小原生插件骨架（可直接投喂给 AI）

```js
class TemplateSource extends ComicSource {
  name = "模板漫画";
  key = "template_source";
  version = "1.0.0";
  minAppVersion = "1.0.0";
  url = "https://example.com";

  capabilities = {
    requiresBrowser: false,
    strictGuard: true,
    coverRefererRequired: true,
    downloadSupported: true,
    matchDomainHints: ["example.com"],
    browserAllowedDomains: ["example.com"],
    mangaUrlTemplate: "/comic/{id}",
    searchUrlTemplate: "/search?q={keyword}",
  };

  _origin() {
    const custom = String(this.loadSetting("baseUrl") || "").trim().replace(/\/+$/, "");
    return /^https?:\/\//i.test(custom) ? custom : this.url;
  }

  discover = {
    tabs: [
      {
        id: "latest",
        title: "最近更新",
        supportsPagination: true,
        load: async (page) => {
          const p = Math.max(1, Number(page || 1));
          const res = await Network.get(`${this._origin()}/list?page=${p}`, {
            Referer: `${this._origin()}/`,
          });
          if (res.status !== 200) throw new Error(`请求失败: HTTP ${res.status}`);
          const doc = new HtmlDocument(res.body);
          const comics = doc.querySelectorAll(".comic-item").map((el) => {
            const a = el.querySelector("a");
            const img = el.querySelector("img");
            return new Comic({
              id: a ? a.attributes["href"].split("/").pop() : "",
              title: a ? a.text.trim() : "",
              cover: img ? (img.attributes["data-src"] || img.attributes["src"] || "") : "",
            });
          }).filter((c) => c.id && c.title);
          return { comics, hasMore: comics.length >= 20, maxPage: comics.length >= 20 ? p + 1 : p };
        },
      },
    ],
  };

  search = {
    load: async (keyword, _options, page) => {
      const p = Math.max(1, Number(page || 1));
      const res = await Network.get(
        `${this._origin()}/search?q=${encodeURIComponent(keyword)}&page=${p}`,
        { Referer: `${this._origin()}/` },
      );
      if (res.status !== 200) throw new Error(`搜索失败: HTTP ${res.status}`);
      return { comics: [], hasMore: false, maxPage: p };
    },
  };

  comic = {
    loadInfo: async (id, _forceRefresh) => {
      return new ComicDetails({
        id,
        title: id,
        cover: "",
        chapters: [],
      });
    },
    loadEp: async (_comicId, _epId) => {
      return { images: [] };
    },
    // 封面仅需 Referer 时不定义 onThumbnailLoad（coverRefererRequired=true 由宿主零开销自动附头）
    onImageLoad: async (url) => new ImageLoadingConfig({
      url,
      headers: { Referer: `${this._origin()}/` },
    }),
  };
}
```
