# Gamanga 插件仓库（gamanga-plugins）

独立的 Gamanga 原生 JS 源插件仓库，与主程序仓库物理隔离，支持自动计算 SHA-256 与在线检测更新。

## 目录结构

```text
gamanga-plugins/
├── index.json            # 兼容 Gamanga 的仓库索引（由 tools/build_index.py 自动生成）
├── scripts/
│   └── copymanga.js      # 拷贝漫画 V4 原生完全版插件
├── tools/
│   └── build_index.py    # 静态规范检查与 index.json 生成器
├── PLUGIN-SDK.md         # Gamanga 原生插件开发规范（含 AI Few-Shot 模板）
└── README.md
```

## 当前插件列表

- **`copymanga` · 拷贝漫画 v4.0.0**（纯浏览器防风控完全版）
  - 原生 Bento 三页签发现页（首页精选 / 分类浏览 / 排行榜）
  - 标准网页登录闭环（`account.loginWithWebview` + `logout`，隔离持久化）
  - `loadInfo(id, forceRefresh)` 缓存穿透 + 卷/话/番外智能重排（支持小数与中文编号）
  - Web Crypto 页面内解密 `contentKey` + 递归 JSON 收图 + 同页 DOM 滚动回退与少页截断检测
  - `onThumbnailLoad` 封面防盗链 + `onImageLoad` 失败回退重试
  - 镜像切换（`select`）、自定义 AES 密钥（`input` + `validator`）、严格页数校验（`switch`）、一键清空缓存（`callback`）

## 本地开发与热调试流程

1. 直接编辑 `scripts/<plugin>.js`。
2. 在 Gamanga「设置 → 扩展 → 插件源」中通过 **「从本地文件导入」** 选择该脚本热加载测试。
3. 改完后生成并校验索引：
   ```powershell
   python -B tools/build_index.py
   python -B tools/build_index.py --check
   ```
4. 提交并推送至你的 GitHub 仓库（如 `kysl2333/gamanga-plugins`）。

## 在 Gamanga 中订阅本仓库

推送至 GitHub 后，在 Gamanga「设置 → 扩展 → 插件源 → 从仓库安装」中填写：

```text
https://raw.githubusercontent.com/kysl2333/gamanga-plugins/main/index.json
```

或使用 jsDelivr 镜像：

```text
https://cdn.jsdelivr.net/gh/kysl2333/gamanga-plugins@main/index.json
```

## 如何让 AI 编写新插件

直接将以下两个文件一起提供给 AI：
- [PLUGIN-SDK.md](PLUGIN-SDK.md)（权威 API 规范与安全红线）
- [scripts/copymanga.js](scripts/copymanga.js)（原生完全版参考实现）

推荐提示词：
> 请严格按照 `PLUGIN-SDK.md` 的 Gamanga 原生插件规范（参考 `scripts/copymanga.js` 的结构与防风控写法），为 `https://目标站点` 编写 `scripts/<key>.js`，实现 `discover`、`search`、`comic.loadInfo(id, forceRefresh)`、`comic.loadEp`、`onThumbnailLoad`、`onImageLoad` 与合理的 `capabilities`/`settings`，写完运行 `python -B tools/build_index.py` 更新索引。
