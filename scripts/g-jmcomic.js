// 禁漫天堂（JMComic）Gamanga 原生完全版插件
// 设计约束：
// 1. 全链路原生 API + Rust Convert AES-256-ECB 解密与 MD5 签名，零浏览器依赖。
// 2. 多 API 节点遇连接/5xx 错误自动顺延故障转移；图片 CDN 主机从 /setting 动态获取并支持手动覆盖。
// 3. 图片反混淆通过 modifyImage 符号化条带重排走 Rust rearrange_rgba 零拷贝通道（非 .gif 且 cid >= 220980）。

class JmComicSource extends ComicSource {
  name = "G-禁漫天堂";
  key = "g-jmcomic";
  version = "1.0.1";
  minAppVersion = "1.0.0";
  url = "https://www.cdnutc.club";

  settings = {
    apiNode: {
      title: "优先 API 节点",
      type: "select",
      default: "https://www.cdnutc.club",
      options: [
        { value: "https://www.cdnutc.club", text: "cdnutc.club（推荐）" },
        { value: "https://www.cdnutc.cc", text: "cdnutc.cc（备用）" },
        { value: "https://www.cdngwc.net", text: "cdngwc.net（备用）" },
        { value: "https://www.cdngwc.club", text: "cdngwc.club（备用）" },
        { value: "https://www.cdnutc.me", text: "cdnutc.me（备用）" },
      ],
      description: "优先使用所选节点，连接失败时会自动切换至其余备用节点。",
    },
    imgHostOverride: {
      title: "自定义图床域名（可选）",
      type: "input",
      default: "",
      validator: "^(|https?://[^\\s/]+.*)$",
      description: "留空时自动从 /setting 接口获取最新图床域名。",
    },
    clearCache: {
      title: "缓存维护",
      type: "callback",
      buttonText: "清空缓存",
      description: "清空内存中的图床配置与详情缓存。",
      callback: () => {
        this._imgHost = "";
        this._imgHostAt = 0;
        this._detailCache.clear();
        return "已清空 G-禁漫天堂 内存缓存";
      },
    },
  };

  capabilities = {
    requiresBrowser: false,
    strictGuard: false,
    coverRefererRequired: false,
    downloadSupported: true,
    maxParallelChapters: 1,
    maxParallelPages: 4,
    detailAutoRefreshCooldownMs: 300000,
    matchDomainHints: ["cdnutc.club", "cdnutc.cc", "cdngwc.net", "cdngwc.club", "cdnutc.me", "18comic.vip", "18comic.org"],
    browserAllowedDomains: ["18comic.vip", "18comic.org"],
    mangaUrlTemplate: "/album/{id}",
    rateLimit: {
      api: { capacity: 6, refillPerSec: 3, minJitterMs: 20, maxJitterMs: 60 },
      cover: { capacity: 20, refillPerSec: 10, minJitterMs: 0, maxJitterMs: 0 },
      image: { capacity: 8, refillPerSec: 5, minJitterMs: 10, maxJitterMs: 30 },
    },
  };

  static _APP_SECRET = "185Hcomic3PAPP7R";
  static _APP_VERSION = "2.1.15";
  static _APP_UA =
    "Mozilla/5.0 (Linux; Android 9; V1938CT Build/PQ3A.190705.11211812; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/91.0.4472.114 Safari/537.36";
  static _NODES = [
    "https://www.cdnutc.club",
    "https://www.cdnutc.cc",
    "https://www.cdngwc.net",
    "https://www.cdngwc.club",
    "https://www.cdnutc.me",
  ];
  static _SCRAMBLE_ID = 220980;
  static _SCRAMBLE_268850 = 268850;
  static _SCRAMBLE_421926 = 421926;

  _imgHost = "";
  _imgHostAt = 0;
  _detailCache = new Map();

  _normalizeOrigin(raw) {
    if (typeof raw !== "string") return "";
    const trimmed = raw.trim().replace(/\/+$/, "");
    return /^https?:\/\/[^\s/]+/i.test(trimmed)
      ? trimmed.replace(/^(https?:\/\/[^/]+).*$/i, "$1")
      : "";
  }

  _orderedNodes() {
    const custom = this._normalizeOrigin(this.loadSetting("baseUrl"));
    const selected = this._normalizeOrigin(this.loadSetting("apiNode"));
    const out = [];
    if (custom) out.push(custom);
    if (selected && out.indexOf(selected) < 0) out.push(selected);
    for (let i = 0; i < JmComicSource._NODES.length; i++) {
      const n = JmComicSource._NODES[i];
      if (out.indexOf(n) < 0) out.push(n);
    }
    return out;
  }

  _md5Hex(text) {
    return Convert.hexEncode(Convert.md5(Convert.encodeUtf8(String(text))));
  }

  _decryptData(b64, ts) {
    const keyHex = this._md5Hex(ts + JmComicSource._APP_SECRET);
    const cipherBytes = Convert.decodeBase64(String(b64 || ""));
    const plainBytes = Convert.decryptAesEcb(cipherBytes, Convert.encodeUtf8(keyHex));
    return JSON.parse(Convert.decodeUtf8(plainBytes));
  }

  async _apiGet(path) {
    const nodes = this._orderedNodes();
    let lastErr = null;
    for (let i = 0; i < nodes.length; i++) {
      const host = nodes[i];
      const ts = String(Math.floor(Date.now() / 1000));
      const token = this._md5Hex(ts + JmComicSource._APP_SECRET);
      try {
        const res = await Network.get(host + path, {
          "User-Agent": JmComicSource._APP_UA,
          token: token,
          tokenparam: ts + "," + JmComicSource._APP_VERSION,
          Accept: "application/json",
        });
        const status = Number((res && res.status) || 0);
        if (status >= 500 && i < nodes.length - 1) {
          lastErr = new Error("禁漫节点 HTTP " + status);
          continue;
        }
        if (status < 200 || status >= 300) {
          const httpErr = new Error("禁漫天堂 API 请求失败（HTTP " + status + "）：" + path);
          if (status >= 400 && status < 500) httpErr._noFailover = true;
          throw httpErr;
        }
        let wrapper;
        try {
          wrapper = JSON.parse(String((res && res.body) || "{}"));
        } catch (_je) {
          const parseErr = new Error("禁漫天堂响应非合法 JSON");
          parseErr._noFailover = true;
          throw parseErr;
        }
        if (wrapper && typeof wrapper.data === "string" && wrapper.data.length > 0) {
          return this._decryptData(wrapper.data, ts);
        }
        if (wrapper && wrapper.data && typeof wrapper.data === "object") {
          return wrapper.data;
        }
        const emptyErr = new Error("禁漫天堂响应缺少 data 字段");
        emptyErr._noFailover = true;
        throw emptyErr;
      } catch (err) {
        lastErr = err;
        if (err && err._noFailover) throw err;
        if (i === nodes.length - 1) throw err;
      }
    }
    throw lastErr || new Error("禁漫天堂所有 API 节点均不可达");
  }

  async _resolveImgHost() {
    const override = this._normalizeOrigin(this.loadSetting("imgHostOverride"));
    if (override) return override;
    if (this._imgHost && Date.now() - this._imgHostAt < 3600000) {
      return this._imgHost;
    }
    try {
      const setting = await this._apiGet("/setting");
      const host = this._normalizeOrigin(setting && setting.img_host);
      if (host) {
        this._imgHost = host;
        this._imgHostAt = Date.now();
        return host;
      }
    } catch (_e) {}
    return "https://cdn-msp3.jmapiproxy3.cc";
  }

  _coverUrl(imgHost, aid) {
    return imgHost + "/media/albums/" + aid + "_3x4.jpg";
  }

  _mapList(items, imgHost) {
    if (!Array.isArray(items)) return [];
    const seen = Object.create(null);
    const out = [];
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (!it || !it.id) continue;
      const aid = String(it.id).trim();
      if (!aid || seen[aid]) continue;
      seen[aid] = 1;
      out.push(new Comic({
        id: aid,
        title: String(it.name || aid).trim(),
        cover: this._coverUrl(imgHost, aid),
        subTitle: String(it.author || "").trim(),
      }));
    }
    return out;
  }

  _scrambleNum(cid, fileName) {
    const numId = Number(cid);
    if (!Number.isFinite(numId) || numId < JmComicSource._SCRAMBLE_ID) return 0;
    if (numId < JmComicSource._SCRAMBLE_268850) return 10;
    const baseName = String(fileName || "").replace(/\.[^.]+$/, "");
    const x = numId < JmComicSource._SCRAMBLE_421926 ? 10 : 8;
    const digest = this._md5Hex(String(numId) + baseName);
    const lastCode = digest.charCodeAt(digest.length - 1);
    return (lastCode % x) * 2 + 2;
  }

  _buildDescrambleScript(slices) {
    // 宿主仅在 modifyImage 为字符串脚本形态时注入 VirtualImage 作为 Image
    const n = Math.max(2, Math.min(64, Math.floor(Number(slices) || 0)));
    return (
      "function modifyImage(image) {" +
      " var w = image.width, h = image.height, s = " + n + ";" +
      " if (w <= 0 || h <= 0 || s <= 1) return image;" +
      " var rem = h % s, segH = Math.floor(h / s);" +
      " var out = Image.empty(w, h), dstY = 0;" +
      " for (var i = s - 1; i >= 0; i--) {" +
      " var curH = (i === s - 1) ? (segH + rem) : segH;" +
      " out.fillImageRangeAt(0, dstY, image, 0, i * segH, w, curH);" +
      " dstY += curH;" +
      " }" +
      " return out;" +
      " }"
    );
  }

  discover = {
    tabs: [
      {
        id: "latest",
        title: "最新更新",
        supportsPagination: true,
        load: async (page) => {
          const p = Math.max(1, Number(page || 1));
          const [imgHost, data] = await Promise.all([
            this._resolveImgHost(),
            this._apiGet("/latest?page=" + p),
          ]);
          const list = Array.isArray(data) ? data : (data && Array.isArray(data.content) ? data.content : []);
          const comics = this._mapList(list, imgHost);
          const hasMore = comics.length >= 20;
          return { comics: comics, hasMore: hasMore, maxPage: hasMore ? p + 1 : p };
        },
      },
      {
        id: "rank",
        title: "热门排行",
        supportsPagination: true,
        filters: [
          {
            key: "order",
            label: "榜单",
            default: "mv",
            options: [
              { value: "mv", label: "总排行" },
              { value: "mv_w", label: "周排行" },
              { value: "mv_m", label: "月排行" },
              { value: "tf", label: "最多爱心" },
              { value: "mp", label: "最多图片" },
            ],
          },
        ],
        load: async (page, filters) => {
          const p = Math.max(1, Number(page || 1));
          const rawO = String((filters && filters.order) || "mv").trim();
          const allowed = new Set(["mv", "mv_w", "mv_m", "tf", "mp"]);
          const order = allowed.has(rawO) ? rawO : "mv";
          const [imgHost, data] = await Promise.all([
            this._resolveImgHost(),
            this._apiGet("/categories/filter?page=" + p + "&o=" + order + "&c=0"),
          ]);
          const list = data && Array.isArray(data.content) ? data.content : [];
          const comics = this._mapList(list, imgHost);
          const total = Number((data && data.total) || 0);
          const hasMore = total > 0 ? p * 80 < total : comics.length >= 20;
          return { comics: comics, hasMore: hasMore && comics.length > 0, maxPage: hasMore ? p + 1 : p };
        },
      },
      {
        id: "category",
        title: "分类浏览",
        supportsPagination: true,
        filters: [
          {
            key: "cate",
            label: "分类",
            default: "doujin",
            options: [
              { value: "0", label: "全部" },
              { value: "doujin", label: "同人" },
              { value: "single", label: "單本" },
              { value: "short", label: "短篇" },
              { value: "hanman", label: "韓漫" },
              { value: "meiman", label: "English" },
              { value: "another_cosplay", label: "Cosplay" },
              { value: "3D", label: "3D" },
              { value: "禁漫漢化組", label: "禁漫漢化組" },
            ],
          },
          {
            key: "order",
            label: "排序",
            default: "mr",
            options: [
              { value: "mr", label: "最新" },
              { value: "mv", label: "最多观看" },
              { value: "tf", label: "最多爱心" },
            ],
          },
        ],
        load: async (page, filters) => {
          const p = Math.max(1, Number(page || 1));
          const cate = String((filters && filters.cate) || "doujin").trim() || "0";
          const rawO = String((filters && filters.order) || "mr").trim();
          const order = /^(mr|mv|tf)$/.test(rawO) ? rawO : "mr";
          const [imgHost, data] = await Promise.all([
            this._resolveImgHost(),
            this._apiGet("/categories/filter?page=" + p + "&o=" + order + "&c=" + encodeURIComponent(cate)),
          ]);
          const list = data && Array.isArray(data.content) ? data.content : [];
          const comics = this._mapList(list, imgHost);
          const total = Number((data && data.total) || 0);
          const hasMore = total > 0 ? p * 80 < total : comics.length >= 20;
          return { comics: comics, hasMore: hasMore && comics.length > 0, maxPage: hasMore ? p + 1 : p };
        },
      },
    ],
  };

  search = {
    optionList: [
      {
        label: "排序",
        type: "select",
        options: [
          { value: "mr", label: "最新" },
          { value: "mv", label: "最多观看" },
          { value: "tf", label: "最多爱心" },
          { value: "mp", label: "最多图片" },
        ],
        default: "mr",
      },
    ],
    load: async (keyword, options, page) => {
      const kw = String(keyword || "").trim();
      const p = Math.max(1, Number(page || 1));
      if (!kw) return { comics: [], hasMore: false, maxPage: 1 };
      const rawO = Array.isArray(options) && options[0] ? String(options[0]).trim() : "mr";
      const order = /^(mr|mv|tf|mp)$/.test(rawO) ? rawO : "mr";
      const imgHost = await this._resolveImgHost();

      const comics = [];
      const seen = Object.create(null);
      const idM = /^(?:jm)?(\d+)$/i.exec(kw);
      const [alb, data] = await Promise.all([
        idM && p === 1 ? this._apiGet("/album?id=" + idM[1]).catch(() => null) : Promise.resolve(null),
        this._apiGet("/search?search_query=" + encodeURIComponent(kw) + "&o=" + order + "&page=" + p),
      ]);
      if (alb && alb.id) {
        const aid = String(alb.id);
        seen[aid] = 1;
        comics.push(new Comic({
          id: aid,
          title: String(alb.name || aid).trim(),
          cover: this._coverUrl(imgHost, aid),
          subTitle: Array.isArray(alb.author) ? alb.author.join(" / ") : String(alb.author || ""),
        }));
      }
      const list = data && Array.isArray(data.content) ? data.content : [];
      const mapped = this._mapList(list, imgHost);
      for (let i = 0; i < mapped.length; i++) {
        if (!seen[mapped[i].id]) {
          seen[mapped[i].id] = 1;
          comics.push(mapped[i]);
        }
      }
      const total = Number((data && data.total) || 0);
      const hasMore = total > 0 ? p * 80 < total : list.length >= 20;
      return { comics: comics, hasMore: hasMore && list.length > 0, maxPage: hasMore ? p + 1 : p };
    },
  };

  comic = {
    loadInfo: async (id, forceRefresh) => {
      const aid = String(id || "").trim().replace(/\D+/g, "");
      if (!aid) throw new Error("禁漫天堂 作品 ID 无效");
      if (!forceRefresh) {
        const hit = this._detailCache.get(aid);
        if (hit && Date.now() - hit.ts < 300000) return hit.value;
      }
      const [imgHost, alb] = await Promise.all([
        this._resolveImgHost(),
        this._apiGet("/album?id=" + aid),
      ]);
      if (!alb || !alb.id) throw new Error("禁漫天堂 未找到作品：" + aid);

      const authors = Array.isArray(alb.author)
        ? alb.author.map(String).filter(Boolean)
        : (alb.author ? [String(alb.author)] : []);
      const tags = Array.isArray(alb.tags) ? alb.tags.map(String).filter(Boolean) : [];
      const series = Array.isArray(alb.series) ? alb.series : [];
      let chapters = null;
      if (series.length > 0) {
        const sorted = series.slice().sort((a, b) => Number(a.sort || 0) - Number(b.sort || 0));
        chapters = sorted.map((ch, idx) => ({
          id: String(ch.id),
          name: String(ch.name || ("第 " + (idx + 1) + " 话")).trim(),
          group: "连载",
        }));
      }

      const details = new ComicDetails({
        id: aid,
        title: String(alb.name || aid).trim(),
        cover: this._coverUrl(imgHost, aid),
        author: authors.join(" / "),
        description: String(alb.description || "").trim(),
        tags: tags,
        chapters: chapters,
      });
      if (this._detailCache.size >= 40) {
        const oldest = this._detailCache.keys().next().value;
        if (oldest !== undefined) this._detailCache.delete(oldest);
      }
      this._detailCache.set(aid, { ts: Date.now(), value: details });
      return details;
    },

    loadEp: async (comicId, epId) => {
      const cid = String(epId || comicId || "").trim().replace(/\D+/g, "");
      if (!cid) throw new Error("禁漫天堂 章节 ID 无效");
      const [imgHost, data] = await Promise.all([
        this._resolveImgHost(),
        this._apiGet("/chapter?id=" + cid),
      ]);
      const rawImages = data && Array.isArray(data.images) ? data.images : [];
      if (rawImages.length === 0) {
        throw new Error("禁漫天堂 未获取到章节图片：" + cid);
      }
      const images = rawImages
        .map((file) => String(file || "").trim())
        .filter(Boolean)
        .map((file) => imgHost + "/media/photos/" + cid + "/" + file);
      return { images: images };
    },

    onImageLoad: async (url) => {
      const m = /\/media\/photos\/(\d+)\/([^/?#]+)/i.exec(String(url || ""));
      const cid = m ? m[1] : "";
      const fileName = m ? m[2] : "";
      const isGif = /\.gif$/i.test(fileName);
      const cfg = { url: url, headers: {} };
      if (cid && fileName && !isGif) {
        const slices = this._scrambleNum(cid, fileName);
        if (slices > 1) {
          cfg.modifyImage = this._buildDescrambleScript(slices);
        }
      }
      return new ImageLoadingConfig(cfg);
    },
  };
}
