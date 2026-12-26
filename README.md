# Gamanga 插件仓库（gamanga-plugins）

独立的 Gamanga 原生 JS 源插件仓库，与主程序仓库物理隔离，支持自动计算 SHA-256 与在线检测更新。所有官方维护插件统一使用 **`G-` 前缀**（`key` 由宿主归一化为小写 `g-*`，UI 名称展示为 `G-*`）。

## 目录结构

```text
gamanga-plugins/
├── index.json               # 兼容 Gamanga 的仓库索引（由 tools/build_index.py 自动生成）
├── scripts/
│   ├── g-copymanga.js       # G-拷贝漫画 V4.1 原生完全版
│   ├── g-goda.js            # G-Goda漫画 V2 原生完全版
│   ├── g-komiic.js          # G-Komiic V2 原生完全版
│   └── g-mangabz.js         # G-MangaBZ V2 原生完全版
├── tools/
│   └── build_index.py       # 静态规范检查与 index.json 生成器
├── PLUGIN-SDK.md            # Gamanga 原生插件开发规范（含 AI Few-Shot 模板）
└── README.md
```

## 当前插件列表

| 插件 ID（`key`） | 展示名 | 版本 | 核心架构与原生特性 |
| --- | --- | --- | --- |
| `g-copymanga` | **G-拷贝漫画** | `4.1.0` | 纯浏览器防风控单一会话；默认域名已更新至 `copy5000.com`；放宽静态封面 CDN 并发并移除 `onThumbnailLoad` 消除发现页封面排队；Bento 三页签发现页、网页登录闭环、`forceRefresh` 缓存穿透、卷/话/番外智能重排、Web Crypto 解密递归收图与少页截断检测 |
| `g-goda` | **G-Goda漫画** | `2.0.0` | 发现/搜索/详情/章节列表走高速 HTTP（多镜像连接失败自动回退且 Referer 动态跟随），仅章节取图调用受控隐藏浏览器解密 `#chapcontent`；路径式搜索 `/s/{kw}`、小数 `order` 排序保护、可配置 API 与双线路图床域名 |
| `g-komiic` | **G-Komiic** | `2.1.0` | 原生 GraphQL 客户端（默认 `komiic.cc`）；热门/最近更新/20 类分类浏览发现页、`/login` 网页登录闭环、配额查询动作按钮、话/卷/番外分组排序（修复服务端乱序与混排）、整章票据缓存（8 分钟 LRU）、单页 `X-Image-Ticket` 与原生宽高 `width`/`height` 透传 |
| `g-mangabz` | **G-MangaBZ** | `2.0.0` | 纯高速 HTTP + 安全 Dean Edwards Packer 解包（零 `eval`）；人气/更新/题材筛选发现页、按 `mh-item` 块解析防丢标题、章节按 `cid` 去重翻转正序、并发批次探测 + 末页夹取判定 + 中段缺失页补查、强制图片 `Referer` 防 403 |

## 本地开发与热调试流程

1. 直接编辑 `scripts/<plugin>.js`。
2. 在 Gamanga「设置 → 扩展 → 插件源」中通过 **「从本地文件导入」** 选择该脚本热加载测试。
3. 改完后生成并校验索引：
   ```powershell
   python -B tools/build_index.py
   python -B tools/build_index.py --check
   ```
4. 提交并推送至本仓库 `origin/main`（当前为私有仓库，公开后即可在应用内直接订阅）。

## 在 Gamanga 中订阅本仓库

仓库切换为公开（或配合访问凭证）后，在 Gamanga「设置 → 扩展 → 插件源 → 从仓库安装」中填写：

```text
https://raw.githubusercontent.com/kysl2333/gamanga-plugins/main/index.json
```

或使用 jsDelivr 镜像：

```text
https://cdn.jsdelivr.net/gh/kysl2333/gamanga-plugins@main/index.json
```

## 如何让 AI 编写新插件

直接将以下文件一起提供给 AI：
- [PLUGIN-SDK.md](PLUGIN-SDK.md)（权威 API 规范、性能实践与安全红线）
- [scripts/g-komiic.js](scripts/g-komiic.js)（HTTP/GraphQL 原生完全版参考）
- [scripts/g-copymanga.js](scripts/g-copymanga.js)（浏览器防风控原生完全版参考）
