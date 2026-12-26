// Hitomi.la Gamanga 原生完全版插件
// 设计约束：
// 1. 列表索引走 .nozomi 大端 int32 Range 分页（每页 20 条 = 80 字节），元数据走 galleries/{id}.js。
// 2. gg.js 仅使用正则提取 b / o / case 集合解析，严禁使用 eval 或 new Function。
// 3. 图片与缩略图均需携带 Referer: https://hitomi.la/，并透传 galleries/{id}.js 中的原生 width/height。
// 4. 封面仅需 Referer：不定义 onThumbnailLoad，由 coverRefererRequired=true 让宿主零开销自动附头。

class HitomiSource extends ComicSource {
  name = "G-Hitomi";
  key = "g-hitomi";
  version = "1.0.0";
  minAppVersion = "1.0.0";
  url = "https://hitomi.la";

  settings = {
    imageFormat: {
      title: "正文图片格式",
      type: "select",
      default: "webp",
      options: [
        { value: "webp", text: "WebP（通用推荐）" },
        { value: "avif", text: "AVIF（体积更小，依赖原生解码）" },
      ],
      description: "AVIF 更省流量但解码开销略高，若遇异常可切回 WebP。",
    },
    ltnDomain: {
      title: "索引与元数据域名",
      type: "input",
      default: "https://ltn.gold-usergeneratedcontent.net",
      validator: "^https?://[^\\s/]+.*$",
      description: "用于拉取 .nozomi 索引、gg.js 与画廊 JSON，通常保持默认即可。",
    },
    clearCache: {
      title: "缓存维护",
      type: "callback",
      buttonText: "清空缓存",
      description: "清空内存中的 gg.js 路由表与画廊元数据缓存。",
      callback: () => {
        this._ggCache = null;
        this._galleryCache.clear();
        return "已清空 G-Hitomi 内存缓存";
      },
    },
  };

  capabilities = {
    requiresBrowser: false,
    strictGuard: false,
    coverRefererRequired: true,
    downloadSupported: true,
    maxParallelChapters: 1,
    maxParallelPages: 4,
    detailAutoRefreshCooldownMs: 300000,
    matchDomainHints: ["hitomi.la", "gold-usergeneratedcontent.net"],
    browserAllowedDomains: ["hitomi.la"],
    mangaUrlTemplate: "/galleries/{id}.html",
    searchUrlTemplate: "/search.html?{keyword}",
    rateLimit: {
      api: { capacity: 8, refillPerSec: 4, minJitterMs: 10, maxJitterMs: 40 },
      cover: { capacity: 20, refillPerSec: 10, minJitterMs: 0, maxJitterMs: 0 },
      image: { capacity: 8, refillPerSec: 5, minJitterMs: 10, maxJitterMs: 30 },
    },
  };

  static _PAGE_SIZE = 20;
  static _GG_TTL_MS = 600000;
  static _CDN_DOMAIN = "gold-usergeneratedcontent.net";
  static _LANG_OPTIONS = [
    { value: "all", label: "全部语言" },
    { value: "chinese", label: "中文" },
    { value: "japanese", label: "日语" },
    { value: "english", label: "英语" },
    { value: "korean", label: "韩语" },
  ];
  static _ALLOWED_LANGS = new Set(["all", "chinese", "japanese", "english", "korean"]);
  static _ALLOWED_PERIODS = new Set(["today", "week", "month", "year"]);
  static _ALLOWED_TYPES = new Set(["doujinshi", "manga", "artistcg", "gamecg", "imageset", "anime"]);

  _ggCache = null;
  _galleryCache = new Map();

  _normalizeOrigin(raw, fallback) {
    if (typeof raw !== "string") return fallback;
    const trimmed = raw.trim().replace(/\/+$/, "");
    return /^https?:\/\/[^\s/]+/i.test(trimmed)
      ? trimmed.replace(/^(https?:\/\/[^/]+).*$/i, "$1")
      : fallback;
  }

  _resolveOrigin() {
    return this._normalizeOrigin(this.loadSetting("baseUrl"), this.url);
  }

  _resolveLtnOrigin() {
    return this._normalizeOrigin(
      this.loadSetting("ltnDomain"),
      "https://ltn." + HitomiSource._CDN_DOMAIN,
    );
  }

  _preferAvif() {
    return String(this.loadSetting("imageFormat") || "webp").trim().toLowerCase() === "avif";
  }

  async _getGg(forceRefresh) {
    if (!forceRefresh && this._ggCache && Date.now() - this._ggCache.ts < HitomiSource._GG_TTL_MS) {
      return this._ggCache;
    }
    const res = await Network.get(this._resolveLtnOrigin() + "/gg.js", {
      Referer: this._resolveOrigin() + "/",
    });
    const status = Number((res && res.status) || 0);
    if (status < 200 || status >= 300) {
      throw new Error("Hitomi gg.js 获取失败（HTTP " + status + "）");
    }
    const src = String((res && res.body) || "");
    const bM = /b\s*:\s*'([^']+)'/.exec(src);
    const defM = /var\s+o\s*=\s*(\d+)/.exec(src);
    const swM = /switch\s*\(\s*g\s*\)\s*\{([\s\S]*?)o\s*=\s*(\d+)\s*;\s*break/.exec(src);
    if (!bM || !defM || !swM) {
      throw new Error("Hitomi gg.js 解析失败（站点路由格式可能变更）");
    }
    const cases = new Set();
    const caseRe = /case\s+(\d+)\s*:/g;
    let cm;
    while ((cm = caseRe.exec(swM[1])) !== null) {
      cases.add(parseInt(cm[1], 10));
    }
    const parsed = {
      ts: Date.now(),
      b: bM[1],
      oDefault: parseInt(defM[1], 10),
      oHit: parseInt(swM[2], 10),
      cases: cases,
    };
    this._ggCache = parsed;
    return parsed;
  }

  _hashNum(hash) {
    const m = /(..)(.)$/.exec(String(hash || ""));
    if (!m) return 0;
    return parseInt(m[2] + m[1], 16);
  }

  _buildThumbUrl(hash, gg) {
    const h = String(hash || "").trim();
    if (h.length < 4) return "";
    const sNum = this._hashNum(h);
    const subIdx = gg.cases.has(sNum) ? gg.oHit : gg.oDefault;
    const subPrefix = String.fromCharCode(97 + subIdx) + "tn";
    return (
      "https://" + subPrefix + "." + HitomiSource._CDN_DOMAIN +
      "/webpbigtn/" + h.charAt(h.length - 1) + "/" + h.slice(h.length - 3, h.length - 1) + "/" + h + ".webp"
    );
  }

  _buildImageUrl(file, gg) {
    const h = String((file && file.hash) || "").trim();
    if (h.length < 4) return "";
    const sNum = this._hashNum(h);
    const subIdx = gg.cases.has(sNum) ? gg.oHit : gg.oDefault;
    const useAvif = this._preferAvif() && Number(file.hasavif) === 1;
    const ext = useAvif ? "avif" : "webp";
    const prefix = useAvif ? "a" : "w";
    return (
      "https://" + prefix + (subIdx + 1) + "." + HitomiSource._CDN_DOMAIN +
      "/" + gg.b + sNum + "/" + h + "." + ext
    );
  }

  async _fetchNozomiRange(path, startIdx, count) {
    const url = this._resolveLtnOrigin() + "/" + path;
    const startByte = Math.max(0, startIdx * 4);
    const endByte = startByte + Math.max(1, count) * 4 - 1;
    const res = await Network.fetchBytes("GET", url, {
      Range: "bytes=" + startByte + "-" + endByte,
      Referer: this._resolveOrigin() + "/",
    });
    const status = Number((res && res.status) || 0);
    if (status === 404 || status === 416) return [];
    if (status !== 200 && status !== 206) {
      throw new Error("Hitomi 索引拉取失败（HTTP " + status + "）：" + path);
    }
    const raw = res && res.body;
    const bytes = raw instanceof Uint8Array
      ? raw
      : (raw instanceof ArrayBuffer ? new Uint8Array(raw) : new Uint8Array(0));
    // 防止代理/CDN 忽略 Range 返回 HTTP 200 全量 .nozomi 触发请求风暴
    let slice = bytes;
    if (status === 200) {
      if (startByte >= bytes.byteLength) return [];
      slice = bytes.subarray(startByte, Math.min(bytes.byteLength, startByte + Math.max(1, count) * 4));
    }
    const view = new DataView(slice.buffer, slice.byteOffset, slice.byteLength);
    const ids = [];
    const total = Math.floor(slice.byteLength / 4);
    for (let i = 0; i < total; i++) {
      const id = view.getInt32(i * 4, false);
      if (id > 0) ids.push(id);
    }
    return ids;
  }

  async _fetchGallery(id, forceRefresh) {
    const gid = String(id || "").trim().replace(/\D+/g, "");
    if (!gid) return null;
    if (!forceRefresh) {
      const hit = this._galleryCache.get(gid);
      if (hit && Date.now() - hit.ts < 600000) {
        this._galleryCache.delete(gid);
        this._galleryCache.set(gid, hit);
        return hit.data;
      }
    }
    const res = await Network.get(this._resolveLtnOrigin() + "/galleries/" + gid + ".js", {
      Referer: this._resolveOrigin() + "/",
    });
    const status = Number((res && res.status) || 0);
    if (status === 404) return null;
    if (status < 200 || status >= 300) {
      throw new Error("Hitomi 画廊元数据获取失败（HTTP " + status + "）：" + gid);
    }
    const body = String((res && res.body) || "");
    const eqIdx = body.indexOf("=");
    if (eqIdx < 0) return null;
    const jsonText = body.slice(eqIdx + 1).trim().replace(/;+\s*$/, "");
    let obj;
    try {
      obj = JSON.parse(jsonText);
    } catch (_e) {
      return null;
    }
    if (this._galleryCache.size >= 160) {
      const oldest = this._galleryCache.keys().next().value;
      if (oldest !== undefined) this._galleryCache.delete(oldest);
    }
    this._galleryCache.set(gid, { ts: Date.now(), data: obj });
    return obj;
  }

  _toComic(g, gg) {
    if (!g || !g.id) return null;
    const title = String(g.japanese_title || g.title || g.id).trim();
    const artists = Array.isArray(g.artists)
      ? g.artists.map((a) => (a && a.artist ? String(a.artist).trim() : "")).filter(Boolean)
      : [];
    const firstFile = Array.isArray(g.files) && g.files.length > 0 ? g.files[0] : null;
    const cover = firstFile && firstFile.hash ? this._buildThumbUrl(firstFile.hash, gg) : "";
    return new Comic({
      id: String(g.id),
      title: title,
      cover: cover,
      subTitle: artists.join(" / "),
    });
  }

  async _hydrateIds(ids, gg) {
    const out = [];
    const batchSize = 6;
    for (let i = 0; i < ids.length; i += batchSize) {
      const slice = ids.slice(i, i + batchSize);
      const batch = await Promise.all(
        slice.map((id) => this._fetchGallery(id, false).catch(() => null)),
      );
      for (let j = 0; j < batch.length; j++) {
        const c = this._toComic(batch[j], gg);
        if (c) out.push(c);
      }
    }
    return out;
  }

  async _loadNozomiPage(path, page) {
    const p = Math.max(1, Number(page || 1));
    const size = HitomiSource._PAGE_SIZE;
    const [ids, gg] = await Promise.all([
      this._fetchNozomiRange(path, (p - 1) * size, size),
      this._getGg(false),
    ]);
    if (ids.length === 0) return { comics: [], hasMore: false, maxPage: p };
    const comics = await this._hydrateIds(ids, gg);
    const hasMore = ids.length >= size;
    return { comics: comics, hasMore: hasMore, maxPage: hasMore ? p + 1 : p };
  }

  _tokenToNozomiPath(token, lang) {
    const raw = String(token || "").trim().toLowerCase();
    if (!raw) return null;
    const colon = raw.indexOf(":");
    if (colon > 0) {
      const ns = raw.slice(0, colon).trim();
      const val = raw.slice(colon + 1).trim().replace(/_/g, " ");
      if (!val) return null;
      const enc = encodeURIComponent(val);
      if (ns === "female" || ns === "male") return "tag/" + ns + ":" + enc + "-" + lang + ".nozomi";
      if (ns === "tag") return "tag/" + enc + "-" + lang + ".nozomi";
      if (ns === "artist") return "artist/" + enc + "-" + lang + ".nozomi";
      if (ns === "group") return "group/" + enc + "-" + lang + ".nozomi";
      if (ns === "series" || ns === "parody") return "series/" + enc + "-" + lang + ".nozomi";
      if (ns === "character") return "character/" + enc + "-" + lang + ".nozomi";
      if (ns === "type" && HitomiSource._ALLOWED_TYPES.has(val)) return "type/" + val + "-" + lang + ".nozomi";
    }
    return null;
  }

  discover = {
    tabs: [
      {
        id: "latest",
        title: "最新更新",
        supportsPagination: true,
        filters: [
          {
            key: "lang",
            label: "语言",
            default: "all",
            options: HitomiSource._LANG_OPTIONS,
          },
        ],
        load: async (page, filters) => {
          const rawLang = String((filters && filters.lang) || "all").trim();
          const lang = HitomiSource._ALLOWED_LANGS.has(rawLang) ? rawLang : "all";
          return this._loadNozomiPage("index-" + lang + ".nozomi", page);
        },
      },
      {
        id: "popular",
        title: "热门排行",
        supportsPagination: true,
        filters: [
          {
            key: "period",
            label: "周期",
            default: "today",
            options: [
              { value: "today", label: "今日" },
              { value: "week", label: "本周" },
              { value: "month", label: "本月" },
              { value: "year", label: "本年" },
            ],
          },
          {
            key: "lang",
            label: "语言",
            default: "all",
            options: HitomiSource._LANG_OPTIONS,
          },
        ],
        load: async (page, filters) => {
          const rawP = String((filters && filters.period) || "today").trim();
          const rawL = String((filters && filters.lang) || "all").trim();
          const period = HitomiSource._ALLOWED_PERIODS.has(rawP) ? rawP : "today";
          const lang = HitomiSource._ALLOWED_LANGS.has(rawL) ? rawL : "all";
          return this._loadNozomiPage("popular/" + period + "-" + lang + ".nozomi", page);
        },
      },
      {
        id: "type",
        title: "作品类型",
        supportsPagination: true,
        filters: [
          {
            key: "type",
            label: "类型",
            default: "doujinshi",
            options: [
              { value: "doujinshi", label: "同人志" },
              { value: "manga", label: "漫画" },
              { value: "artistcg", label: "画师 CG" },
              { value: "gamecg", label: "游戏 CG" },
              { value: "imageset", label: "图集" },
              { value: "anime", label: "动画" },
            ],
          },
          {
            key: "lang",
            label: "语言",
            default: "all",
            options: HitomiSource._LANG_OPTIONS,
          },
        ],
        load: async (page, filters) => {
          const rawT = String((filters && filters.type) || "doujinshi").trim();
          const rawL = String((filters && filters.lang) || "all").trim();
          const type = HitomiSource._ALLOWED_TYPES.has(rawT) ? rawT : "doujinshi";
          const lang = HitomiSource._ALLOWED_LANGS.has(rawL) ? rawL : "all";
          return this._loadNozomiPage("type/" + type + "-" + lang + ".nozomi", page);
        },
      },
    ],
  };

  search = {
    load: async (keyword, _options, page) => {
      const kw = String(keyword || "").trim();
      const p = Math.max(1, Number(page || 1));
      if (!kw) return { comics: [], hasMore: false, maxPage: 1 };

      // 纯数字画廊 ID 直达
      const idM = /^#?(\d+)$/.exec(kw);
      if (idM) {
        if (p > 1) return { comics: [], hasMore: false, maxPage: 1 };
        const [g, gg] = await Promise.all([
          this._fetchGallery(idM[1], false),
          this._getGg(false),
        ]);
        const c = this._toComic(g, gg);
        return { comics: c ? [c] : [], hasMore: false, maxPage: 1 };
      }

      // 先提取 lang:xxx，再构造命名空间标签路径（避免标签写在 lang 之前失效）
      const parts = kw.split(/\s+(?=[a-z]+:)/i);
      let lang = "all";
      const tagParts = [];
      for (let i = 0; i < parts.length; i++) {
        const part = parts[i].trim();
        if (!part) continue;
        if (/^(?:lang|language):/i.test(part)) {
          const lv = part.split(":")[1].trim().toLowerCase();
          if (HitomiSource._ALLOWED_LANGS.has(lv)) lang = lv;
        } else {
          tagParts.push(part);
        }
      }
      const paths = [];
      for (let i = 0; i < tagParts.length; i++) {
        const path = this._tokenToNozomiPath(tagParts[i], lang);
        if (path) paths.push(path);
      }

      if (paths.length === 1) {
        return this._loadNozomiPage(paths[0], p);
      }
      if (paths.length > 3) {
        throw new Error("Hitomi 多标签交集查询最多支持 3 个标签，请精简查询条件");
      }
      if (paths.length > 1) {
        const [gg, ...lists] = await Promise.all([
          this._getGg(false),
          ...paths.map((pt) => this._fetchNozomiRange(pt, 0, 500)),
        ]);
        const sets = lists.slice(1).map((arr) => new Set(arr));
        const common = lists[0].filter((id) => sets.every((s) => s.has(id)));
        const size = HitomiSource._PAGE_SIZE;
        const slice = common.slice((p - 1) * size, p * size);
        const comics = await this._hydrateIds(slice, gg);
        const hasMore = p * size < common.length;
        return { comics: comics, hasMore: hasMore, maxPage: hasMore ? p + 1 : p };
      }

      // 无前缀关键词：并行探测 tag / artist / series 精确索引
      const norm = kw.toLowerCase().replace(/_/g, " ");
      const enc = encodeURIComponent(norm);
      const candidates = [
        "tag/" + enc + "-all.nozomi",
        "artist/" + enc + "-all.nozomi",
        "series/" + enc + "-all.nozomi",
      ];
      const size = HitomiSource._PAGE_SIZE;
      const [gg, ...candidateIds] = await Promise.all([
        this._getGg(false),
        ...candidates.map((pt) => this._fetchNozomiRange(pt, (p - 1) * size, size)),
      ]);
      for (let i = 0; i < candidateIds.length; i++) {
        const ids = candidateIds[i];
        if (ids.length > 0) {
          const comics = await this._hydrateIds(ids, gg);
          const hasMore = ids.length >= size;
          return { comics: comics, hasMore: hasMore, maxPage: hasMore ? p + 1 : p };
        }
      }
      return { comics: [], hasMore: false, maxPage: p };
    },
  };

  comic = {
    loadInfo: async (id, forceRefresh) => {
      const gid = String(id || "").trim().replace(/\D+/g, "");
      if (!gid) throw new Error("Hitomi 画廊 ID 无效");
      const [g, gg] = await Promise.all([
        this._fetchGallery(gid, Boolean(forceRefresh)),
        this._getGg(false),
      ]);
      if (!g) throw new Error("Hitomi 未找到画廊：" + gid);

      const title = String(g.japanese_title || g.title || gid).trim();
      const artists = Array.isArray(g.artists)
        ? g.artists.map((a) => (a && a.artist ? String(a.artist).trim() : "")).filter(Boolean)
        : [];
      const groups = Array.isArray(g.groups)
        ? g.groups.map((a) => (a && a.group ? String(a.group).trim() : "")).filter(Boolean)
        : [];
      const tags = [];
      if (g.type) tags.push(String(g.type));
      if (g.language) tags.push(String(g.language));
      if (Array.isArray(g.tags)) {
        for (let i = 0; i < g.tags.length; i++) {
          const t = g.tags[i];
          if (!t || !t.tag) continue;
          const label = t.female ? "♀ " + t.tag : (t.male ? "♂ " + t.tag : String(t.tag));
          tags.push(label);
        }
      }
      const files = Array.isArray(g.files) ? g.files : [];
      const cover = files.length > 0 && files[0].hash ? this._buildThumbUrl(files[0].hash, gg) : "";
      const descLines = [];
      if (groups.length > 0) descLines.push("社团：" + groups.join(" / "));
      if (g.date) descLines.push("日期：" + String(g.date));
      if (files.length > 0) descLines.push("页数：" + files.length + "P");
      if (g.title && g.japanese_title && g.title !== g.japanese_title) descLines.push("英文名：" + g.title);

      return new ComicDetails({
        id: gid,
        title: title,
        cover: cover,
        author: artists.join(" / "),
        description: descLines.join("\n"),
        tags: tags,
        chapters: null,
      });
    },

    loadEp: async (comicId) => {
      const gid = String(comicId || "").trim().replace(/\D+/g, "");
      if (!gid) throw new Error("Hitomi 画廊 ID 无效");
      const [g, gg] = await Promise.all([
        this._fetchGallery(gid, false),
        this._getGg(false),
      ]);
      if (!g || !Array.isArray(g.files) || g.files.length === 0) {
        throw new Error("Hitomi 未获取到画廊图片列表：" + gid);
      }
      const referer = this._resolveOrigin() + "/";
      const images = [];
      for (let i = 0; i < g.files.length; i++) {
        const file = g.files[i];
        const url = this._buildImageUrl(file, gg);
        if (!url) continue;
        const out = {
          url: url,
          referer: referer,
          headers: { Referer: referer },
        };
        const w = Number(file.width);
        const h = Number(file.height);
        if (Number.isFinite(w) && w > 0 && Number.isFinite(h) && h > 0) {
          out.width = Math.round(w);
          out.height = Math.round(h);
        }
        images.push(out);
      }
      if (images.length === 0) throw new Error("Hitomi 画廊无可加载图片：" + gid);
      return { images: images };
    },

    onImageLoad: async (url) => {
      const referer = this._resolveOrigin() + "/";
      const hashM = /\/([0-9a-f]{40,64})\.(webp|avif)(?:[?#]|$)/i.exec(String(url || ""));
      return new ImageLoadingConfig({
        url: url,
        headers: { Referer: referer },
        onLoadFailed: async () => {
          let retryUrl = url;
          if (hashM) {
            const isAvif = hashM[2].toLowerCase() === "avif";
            try {
              const gg = await this._getGg(true);
              let nextUrl = this._buildImageUrl({ hash: hashM[1], hasavif: isAvif ? 1 : 0 }, gg);
              if (isAvif && (!nextUrl || nextUrl === url)) {
                // AVIF 拉取/解码失败时回退至 WebP 线路
                const sNum = this._hashNum(hashM[1]);
                const subIdx = gg.cases.has(sNum) ? gg.oHit : gg.oDefault;
                nextUrl = "https://w" + (subIdx + 1) + "." + HitomiSource._CDN_DOMAIN + "/" + gg.b + sNum + "/" + hashM[1] + ".webp";
              }
              if (nextUrl && nextUrl !== url) retryUrl = nextUrl;
            } catch (_e) {}
          }
          return new ImageLoadingConfig({
            url: retryUrl,
            headers: { Referer: referer },
          });
        },
      });
    },
  };
}
