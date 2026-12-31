/**
 * G-MangaDex — Gamanga 专用版 MangaDex 在线源插件
 *
 * 特性：
 * - 完整适配 Gamanga 原生 PLUGIN-SDK（capabilities / discover.tabs / forceRefresh / Guard.report）
 * - 自动根据搜索词语言匹配中文 / 英文 / 日文标题（读取 title + altTitles）
 * - 章节按语言/国家分组，严格区分「话」与「卷」避免 Vol.N 前缀误判
 * - 直连 MangaDex API v5 与 MangaDex@Home CDN，无需浏览器过盾
 */

const DISCOVER_ORIGIN_FILTER = {
  key: "origin",
  label: "作品地区",
  default: "all",
  options: [
    { value: "all", label: "全部地区" },
    { value: "ja", label: "日漫" },
    { value: "ko", label: "韩漫" },
    { value: "zh,zh-hk", label: "国漫" },
    { value: "en", label: "欧美" },
  ],
}

const DISCOVER_LANGUAGE_FILTER = {
  key: "language",
  label: "章节语言",
  default: "all",
  options: [
    { value: "all", label: "全部语言" },
    { value: "zh,zh-hk", label: "中文" },
    { value: "zh", label: "简体中文" },
    { value: "zh-hk", label: "繁体中文" },
    { value: "en", label: "English" },
    { value: "ja", label: "日本語" },
    { value: "ko", label: "한국어" },
    { value: "es,es-la", label: "Español" },
    { value: "pt-br,pt", label: "Português" },
    { value: "fr", label: "Français" },
    { value: "ru", label: "Русский" },
  ],
}

class GMangaDex extends ComicSource {
  name = "G-MangaDex"
  key = "g-mangadex"
  version = "1.1.6"
  minAppVersion = "1.0.0"
  url = "https://mangadex.org"

  capabilities = {
    requiresBrowser: false,
    strictGuard: false,
    coverRefererRequired: true,
    downloadSupported: true,
    matchDomainHints: ["mangadex.org", "api.mangadex.org", "uploads.mangadex.org"],
    browserAllowedDomains: ["mangadex.org"],
    mangaUrlTemplate: "https://mangadex.org/title/{id}",
    searchUrlTemplate: "https://mangadex.org/titles?q={keyword}",
    rateLimit: {
      api: { capacity: 4, refillPerSec: 1.5, minJitterMs: 40, maxJitterMs: 120 },
      cover: { capacity: 3, refillPerSec: 2, minJitterMs: 30, maxJitterMs: 100 },
      image: { capacity: 6, refillPerSec: 4, minJitterMs: 20, maxJitterMs: 80 },
    },
  }

  settings = {
    titleLanguage: {
      title: "默认标题语言",
      type: "select",
      options: [
        { value: "zh", text: "中文优先（搜索时自动跟随输入语言）" },
        { value: "en", text: "English 优先" },
        { value: "ja", text: "日本語优先" },
      ],
      default: "zh",
    },
    chapterLanguages: {
      title: "章节语言筛选",
      type: "select",
      options: [
        { value: "all", text: "全部语言（按国家/语言自动分组）" },
        { value: "zh,zh-hk", text: "仅中文（简/繁）" },
        { value: "zh,zh-hk,en", text: "中文 + 英文" },
        { value: "zh,zh-hk,en,ja", text: "中 + 英 + 日" },
        { value: "en", text: "仅英文" },
        { value: "ja", text: "仅日文" },
      ],
      default: "all",
    },
    imageQuality: {
      title: "图片画质",
      type: "select",
      options: [
        { value: "data", text: "原图 (Data)" },
        { value: "data-saver", text: "省流压缩 (Data-Saver)" },
      ],
      default: "data",
    },
    coverQuality: {
      title: "封面清晰度",
      type: "select",
      options: [
        { value: "256", text: "轻量 256px（推荐，加载快）" },
        { value: "512", text: "中等 512px" },
        { value: "original", text: "原图" },
      ],
      default: "256",
    },
    contentRatings: {
      title: "内容分级",
      type: "select",
      options: [
        { value: "safe,suggestive", text: "全年龄 + 轻微擦边 (Safe / Suggestive)" },
        { value: "safe", text: "仅全年龄 (Safe)" },
        { value: "safe,suggestive,erotica", text: "含成人向 (Erotica)" },
        { value: "safe,suggestive,erotica,pornographic", text: "全部 (含 Pornographic)" },
      ],
      default: "safe,suggestive",
    },
    apiBaseUrl: {
      title: "API 根地址",
      type: "input",
      default: "https://api.mangadex.org",
    },
    clearCache: {
      title: "详情缓存",
      type: "callback",
      buttonText: "清理缓存",
      callback: () => {
        if (this._infoCache) this._infoCache.clear()
        if (this._titleLangHint) this._titleLangHint.clear()
        if (this._chapterLangHint) this._chapterLangHint.clear()
        return "已清理 G-MangaDex 缓存"
      },
    },
  }

  init() {
    this._infoCache = new Map()
    this._titleLangHint = new Map()
    this._chapterLangHint = new Map()
    this._langOrder = [
      "zh", "zh-hk", "en", "ja", "ko",
      "es", "es-la", "pt-br", "pt", "fr",
      "de", "ru", "id", "vi", "th",
      "it", "pl", "tr", "ar", "uk",
    ]
    this._langLabel = {
      "zh": "简体中文 (CN)",
      "zh-hk": "繁体中文 (TW/HK)",
      "en": "English (EN)",
      "ja": "日本語 (JP)",
      "ko": "한국어 (KR)",
      "es": "Español (ES)",
      "es-la": "Español LA (ES-LA)",
      "pt-br": "Português BR (PT-BR)",
      "pt": "Português (PT)",
      "fr": "Français (FR)",
      "de": "Deutsch (DE)",
      "ru": "Русский (RU)",
      "id": "Bahasa Indonesia (ID)",
      "vi": "Tiếng Việt (VI)",
      "th": "ภาษาไทย (TH)",
      "it": "Italiano (IT)",
      "pl": "Polski (PL)",
      "tr": "Türkçe (TR)",
      "ar": "العربية (AR)",
      "uk": "Українська (UK)",
    }
    this._statusLabel = {
      "ongoing": "连载中",
      "completed": "已完结",
      "hiatus": "休刊中",
      "cancelled": "已取消",
    }
  }

  _siteOrigin() {
    const custom = String(this.loadSetting("baseUrl") || "").trim().replace(/\/+$/, "")
    return /^https?:\/\//i.test(custom) ? custom : this.url
  }

  _apiBase() {
    const custom = String(this.loadSetting("apiBaseUrl") || "").trim().replace(/\/+$/, "")
    return /^https?:\/\//i.test(custom) ? custom : "https://api.mangadex.org"
  }

  _getRatings() {
    const raw = String(this.loadSetting("contentRatings") || "safe,suggestive")
    return raw.split(",").map(s => s.trim()).filter(Boolean)
  }

  _getChapterLangs() {
    const raw = String(this.loadSetting("chapterLanguages") || "all")
    if (raw === "all") return []
    return raw.split(",").map(s => s.trim()).filter(Boolean)
  }

  _formatLangListLabel(langs) {
    if (!langs || langs.length === 0) return "全部语言"
    const key = langs.join(",")
    const presetLabels = {
      "zh,zh-hk": "中文",
      "zh,zh-hk,en": "中文/英文",
      "zh,zh-hk,en,ja": "中/英/日文",
      "en": "英文",
      "ja": "日文",
      "ko": "韩文",
    }
    if (presetLabels[key]) return presetLabels[key]
    return langs.map(l => (this._langLabel && this._langLabel[l]) || l.toUpperCase()).join(" / ")
  }

  _chapterLangFilterLabel() {
    return this._formatLangListLabel(this._getChapterLangs())
  }

  _parseLangParam(rawLang) {
    if (!rawLang || rawLang === "all") return []
    return String(rawLang).split(",").map(s => s.trim().toLowerCase()).filter(Boolean)
  }

  _applyOriginFilter(params, rawOrigin) {
    const origins = this._parseLangParam(rawOrigin)
    if (origins.length > 0) params["originalLanguage[]"] = origins
  }

  _applyLanguageFilter(params, rawLang) {
    const langs = this._parseLangParam(rawLang)
    if (langs.length > 0) params["availableTranslatedLanguage[]"] = langs
  }

  _rememberChapterLangHint(mangaId, rawLang) {
    if (!mangaId || !this._chapterLangHint) return
    const langs = this._parseLangParam(rawLang)
    if (langs.length === 0) {
      this._chapterLangHint.delete(mangaId)
      return
    }
    if (this._chapterLangHint.size >= 200) {
      const oldest = this._chapterLangHint.keys().next().value
      if (oldest !== undefined) this._chapterLangHint.delete(oldest)
    }
    this._chapterLangHint.set(mangaId, langs)
  }

  _detectQueryLang(keyword) {
    const s = String(keyword || "").trim()
    if (!s) return null
    if (/[\u3040-\u30FF]/.test(s)) return "ja"
    if (/[\u4E00-\u9FFF\u3400-\u4DBF]/.test(s)) return "zh"
    if (/[A-Za-z]/.test(s)) return "en"
    return null
  }

  _rememberTitleLang(mangaId, lang) {
    if (!mangaId || !lang || !this._titleLangHint) return
    if (this._titleLangHint.size >= 200) {
      const oldest = this._titleLangHint.keys().next().value
      if (oldest !== undefined) this._titleLangHint.delete(oldest)
    }
    this._titleLangHint.set(mangaId, lang)
  }

  _langPriority(preferredLang) {
    const pref = preferredLang || this.loadSetting("titleLanguage") || "zh"
    if (pref === "en") return ["en", "ja-ro", "zh", "zh-hk", "ja"]
    if (pref === "ja") return ["ja", "ja-ro", "zh", "zh-hk", "en"]
    return ["zh", "zh-hk", "zh-ro", "en", "ja", "ja-ro"]
  }

  discover = {
    tabs: [
      {
        id: "home",
        title: "精选推荐",
        subtitle: "热门关注与最新更新",
        supportsPagination: false,
        filters: [DISCOVER_ORIGIN_FILTER, DISCOVER_LANGUAGE_FILTER],
        load: async (_page, filters) => {
          const f = filters || {}
          const baseParams = { hasAvailableChapters: "true" }
          this._applyOriginFilter(baseParams, f.origin)
          this._applyLanguageFilter(baseParams, f.language)
          const [popular, latest, topRated] = await Promise.all([
            this._queryMangaList(Object.assign({ "order[followedCount]": "desc" }, baseParams), 1, 10, null, "", f.language),
            this._queryMangaList(Object.assign({ "order[latestUploadedChapter]": "desc" }, baseParams), 1, 12, null, "", f.language),
            this._queryMangaList(Object.assign({ "order[rating]": "desc" }, baseParams), 1, 12, null, "", f.language),
          ])
          return {
            sections: [
              { id: "popular", title: "热门关注", layout: "featured", comics: popular.comics },
              { id: "latest", title: "最新更新", layout: "row", comics: latest.comics },
              { id: "top_rated", title: "高分口碑", layout: "grid", comics: topRated.comics },
            ],
            hasMore: false,
            maxPage: 1,
          }
        },
      },
      {
        id: "browse",
        title: "分类排行",
        supportsPagination: true,
        filters: [
          DISCOVER_ORIGIN_FILTER,
          DISCOVER_LANGUAGE_FILTER,
          {
            key: "sort",
            label: "排序",
            default: "followedCount",
            options: [
              { value: "followedCount", label: "热门关注" },
              { value: "latestUploadedChapter", label: "最新更新" },
              { value: "rating", label: "高分排行" },
              { value: "createdAt", label: "新收录" },
            ],
          },
          {
            key: "status",
            label: "连载状态",
            default: "all",
            options: [
              { value: "all", label: "全部" },
              { value: "ongoing", label: "连载中" },
              { value: "completed", label: "已完结" },
              { value: "hiatus", label: "休刊中" },
            ],
          },
          {
            key: "demographic",
            label: "读者群",
            default: "all",
            options: [
              { value: "all", label: "全部" },
              { value: "shounen", label: "少年" },
              { value: "seinen", label: "青年" },
              { value: "shoujo", label: "少女" },
              { value: "josei", label: "女性" },
            ],
          },
        ],
        load: async (page, filters) => {
          const f = filters || {}
          const sortKey = f.sort || "followedCount"
          const params = { hasAvailableChapters: "true" }
          params[`order[${sortKey}]`] = "desc"
          this._applyOriginFilter(params, f.origin)
          this._applyLanguageFilter(params, f.language)
          if (f.status && f.status !== "all") params["status[]"] = [f.status]
          if (f.demographic && f.demographic !== "all") params["publicationDemographic[]"] = [f.demographic]
          return this._queryMangaList(params, page, 24, null, "", f.language)
        },
      },
    ],
  }

  search = {
    optionList: [
      {
        label: "排序",
        type: "select",
        options: [
          { value: "relevance", label: "相关度" },
          { value: "followedCount", label: "热门关注" },
          { value: "latestUploadedChapter", label: "最新更新" },
          { value: "rating", label: "高分排行" },
          { value: "createdAt", label: "最新收录" },
        ],
        default: "relevance",
      },
      {
        label: "状态",
        type: "select",
        options: [
          { value: "all", label: "全部" },
          { value: "ongoing", label: "连载中" },
          { value: "completed", label: "已完结" },
          { value: "hiatus", label: "休刊中" },
          { value: "cancelled", label: "已取消" },
        ],
        default: "all",
      },
      {
        label: "地区",
        type: "select",
        options: [
          { value: "all", label: "全部地区" },
          { value: "ja", label: "日漫" },
          { value: "ko", label: "韩漫" },
          { value: "zh,zh-hk", label: "国漫" },
          { value: "en", label: "欧美" },
        ],
        default: "all",
      },
      {
        label: "章节语言",
        type: "select",
        options: [
          { value: "all", label: "全部语言" },
          { value: "zh,zh-hk", label: "中文" },
          { value: "en", label: "English" },
          { value: "ja", label: "日本語" },
          { value: "ko", label: "한국어" },
        ],
        default: "all",
      },
    ],
    load: async (keyword, options, page) => {
      const kw = String(keyword || "").trim()
      const sortKey = (options && options[0]) || "relevance"
      const statusVal = (options && options[1]) || "all"
      const originVal = (options && options[2]) || "all"
      const langVal = (options && options[3]) || "all"
      const params = {}
      if (kw) params.title = kw
      params[`order[${sortKey}]`] = "desc"
      if (statusVal && statusVal !== "all") params["status[]"] = [statusVal]
      this._applyOriginFilter(params, originVal)
      this._applyLanguageFilter(params, langVal)
      const queryLang = this._detectQueryLang(kw)
      return this._queryMangaList(params, page, 24, queryLang, kw, langVal)
    },
  }

  _collectTitles(attr) {
    const buckets = {}
    const pushTitle = (lang, val) => {
      if (!lang || !val || typeof val !== "string") return
      const trimmed = val.trim()
      if (!trimmed) return
      const k = String(lang).toLowerCase()
      if (!buckets[k]) buckets[k] = []
      if (!buckets[k].includes(trimmed)) buckets[k].push(trimmed)
    }
    if (attr && attr.title && typeof attr.title === "object") {
      for (const [k, v] of Object.entries(attr.title)) pushTitle(k, v)
    }
    if (attr && Array.isArray(attr.altTitles)) {
      for (const item of attr.altTitles) {
        if (!item || typeof item !== "object") continue
        for (const [k, v] of Object.entries(item)) pushTitle(k, v)
      }
    }
    return buckets
  }

  _pickMangaTitle(attr, fallback, preferredLang, queryKeyword) {
    const buckets = this._collectTitles(attr)
    const order = this._langPriority(preferredLang)
    const kw = String(queryKeyword || "").trim().toLowerCase()

    for (const lang of order) {
      const list = buckets[lang]
      if (!list || list.length === 0) continue
      if (kw) {
        const hit = list.find(t => t.toLowerCase().includes(kw))
        if (hit) return hit
      }
      return list[0]
    }
    for (const list of Object.values(buckets)) {
      if (list && list.length > 0) return list[0]
    }
    return fallback || ""
  }

  _pickLocalizedMap(mapObj, fallback, preferredLang) {
    if (!mapObj || typeof mapObj !== "object") return fallback || ""
    const order = this._langPriority(preferredLang)
    for (const lang of order) {
      if (mapObj[lang] && String(mapObj[lang]).trim()) {
        return String(mapObj[lang]).trim()
      }
    }
    for (const val of Object.values(mapObj)) {
      if (val && String(val).trim()) return String(val).trim()
    }
    return fallback || ""
  }

  _buildCoverUrl(mangaId, fileName) {
    if (!mangaId || !fileName) return ""
    const q = String(this.loadSetting("coverQuality") || "256")
    const suffix = q === "original" ? "" : `.${q}.jpg`
    return `https://uploads.mangadex.org/covers/${mangaId}/${fileName}${suffix}`
  }

  _extractCover(manga) {
    const rels = Array.isArray(manga && manga.relationships) ? manga.relationships : []
    const coverRel = rels.find(r => r && r.type === "cover_art" && r.attributes && r.attributes.fileName)
    return coverRel ? this._buildCoverUrl(manga.id, coverRel.attributes.fileName) : ""
  }

  _extractAuthors(manga) {
    const rels = Array.isArray(manga && manga.relationships) ? manga.relationships : []
    const names = []
    for (const r of rels) {
      if ((r.type === "author" || r.type === "artist") && r.attributes && r.attributes.name) {
        const n = String(r.attributes.name).trim()
        if (n && !names.includes(n)) names.push(n)
      }
    }
    return names
  }

  _extractTags(attr, preferredLang) {
    const rawTags = Array.isArray(attr && attr.tags) ? attr.tags : []
    const out = []
    for (const t of rawTags) {
      const name = this._pickLocalizedMap(t && t.attributes && t.attributes.name, "", preferredLang)
      if (name && !out.includes(name)) out.push(name)
    }
    return out
  }

  _toComic(manga, preferredLang, queryKeyword) {
    const attr = (manga && manga.attributes) || {}
    const authors = this._extractAuthors(manga)
    return new Comic({
      id: manga.id,
      title: this._pickMangaTitle(attr, manga.id, preferredLang, queryKeyword),
      subTitle: authors.join(" / "),
      cover: this._extractCover(manga),
      tags: this._extractTags(attr, preferredLang).slice(0, 6),
      description: this._pickLocalizedMap(attr.description, "", preferredLang),
    })
  }

  _buildUrl(path, params) {
    const pairs = []
    for (const [k, v] of Object.entries(params || {})) {
      if (v === undefined || v === null || v === "") continue
      if (Array.isArray(v)) {
        for (const item of v) {
          if (item !== undefined && item !== null && item !== "") {
            pairs.push(`${encodeURIComponent(k)}=${encodeURIComponent(String(item))}`)
          }
        }
      } else {
        pairs.push(`${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
      }
    }
    const qs = pairs.length ? `?${pairs.join("&")}` : ""
    return `${this._apiBase()}${path}${qs}`
  }

  async _apiGet(path, params) {
    const url = this._buildUrl(path, params)
    const res = await Network.get(url, { Accept: "application/json" })
    if (res.status === 429) {
      const headers = res.headers || {}
      const retryRaw = headers["retry-after"] || headers["Retry-After"] || "5"
      const waitSec = Math.max(1, parseInt(String(retryRaw), 10) || 5)
      if (typeof Guard !== "undefined" && Guard && typeof Guard.report === "function") {
        Guard.report("short", waitSec)
      }
      throw new Error(`MangaDex 接口限流（HTTP 429），请 ${waitSec} 秒后重试`)
    }
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`MangaDex 请求失败（HTTP ${res.status}）`)
    }
    let data
    try {
      data = JSON.parse(res.body)
    } catch (_) {
      throw new Error("MangaDex 响应 JSON 解析失败")
    }
    if (data && data.result === "error") {
      const detail = Array.isArray(data.errors) && data.errors[0] && data.errors[0].detail
      throw new Error(detail ? `MangaDex API 错误：${detail}` : "MangaDex API 返回错误")
    }
    return data
  }

  async _queryMangaList(extraParams, page, limit, preferredLang, queryKeyword, chapterLangHint) {
    const p = Math.max(1, Number(page || 1))
    const pageSize = Math.min(48, Math.max(1, Number(limit || 18)))
    const offset = (p - 1) * pageSize
    if (offset >= 10000) return { comics: [], hasMore: false, maxPage: Math.floor(10000 / pageSize) }

    const params = Object.assign(
      {
        limit: pageSize,
        offset,
        "includes[]": ["cover_art", "author", "artist"],
        "contentRating[]": this._getRatings(),
      },
      extraParams || {},
    )
    const data = await this._apiGet("/manga", params)
    const list = Array.isArray(data && data.data) ? data.data : []
    const total = Math.min(Number((data && data.total) || list.length), 10000)
    const maxPage = Math.max(1, Math.ceil(total / pageSize))
    const comics = list.map(m => {
      if (queryKeyword && preferredLang) this._rememberTitleLang(m.id, preferredLang)
      if (chapterLangHint !== undefined) this._rememberChapterLangHint(m.id, chapterLangHint)
      return this._toComic(m, preferredLang, queryKeyword)
    })
    return { comics, hasMore: p < maxPage && comics.length > 0, maxPage }
  }

  async _hasExternalChapters(id, ratings, langs) {
    try {
      // CONSTRAINT: MangaDex 外链章节的 pages 恒为 0，探测时必须开启 includeEmptyPages=1。
      const params = {
        limit: 10,
        offset: 0,
        "contentRating[]": ratings,
        includeExternalUrl: 1,
        includeEmptyPages: 1,
      }
      if (langs && langs.length > 0) params["translatedLanguage[]"] = langs
      const res = await this._apiGet(`/manga/${id}/feed`, params)
      const batch = Array.isArray(res && res.data) ? res.data : []
      return batch.some(ch => ch && ch.attributes && !!ch.attributes.externalUrl)
    } catch (_) {
      return false
    }
  }

  _formatChapterName(ca, lang, groupName) {
    const isZh = lang === "zh" || lang === "zh-hk"
    const chNum = ca && ca.chapter ? String(ca.chapter).trim() : ""
    const volNum = ca && ca.volume ? String(ca.volume).trim() : ""
    const chTitle = ca && ca.title ? String(ca.title).trim() : ""

    // 注意：MangaDex 平台条目均为单话/短篇/番外，不托管整本单行本；
    // 即使 chapter 为空且仅填了 volume，也只代表所属卷的附赠番外，严禁拼接「第N卷 / Vol.N」，
    // 否则会被宿主归类为「卷」而非「话」。
    let base
    if (chNum) {
      base = isZh ? `第${chNum}话` : `Ch.${chNum}`
    } else if (volNum) {
      base = isZh ? `第${volNum}册番外` : `Extra (V${volNum})`
    } else {
      base = isZh ? "短篇" : "Oneshot"
    }

    if (chTitle) base += ` - ${chTitle}`
    if (groupName) base += ` [${groupName}]`
    return base
  }

  _sortChapters(items) {
    const parseNum = (v) => {
      if (v === undefined || v === null || v === "") return Number.POSITIVE_INFINITY
      const n = parseFloat(String(v))
      return Number.isFinite(n) ? n : Number.POSITIVE_INFINITY
    }
    return items.slice().sort((a, b) => {
      const ca = parseNum(a.chapter)
      const cb = parseNum(b.chapter)
      if (ca !== cb) return ca - cb
      const va = parseNum(a.volume)
      const vb = parseNum(b.volume)
      if (va !== vb) return va - vb
      return String(a.publishAt || "").localeCompare(String(b.publishAt || ""))
    })
  }

  comic = {
    loadInfo: async (id, forceRefresh) => {
      const force = forceRefresh === true || !!(forceRefresh && forceRefresh.forceRefresh)
      const preferredLang = (this._titleLangHint && this._titleLangHint.get(id))
        || this.loadSetting("titleLanguage")
        || "zh"
      const langFilter = this._getChapterLangs()
      const hintLangs = langFilter.length === 0 && this._chapterLangHint
        ? (this._chapterLangHint.get(id) || [])
        : []
      const ratings = this._getRatings()
      const cacheKey = `${id}::${preferredLang}::${langFilter.join(",")}::${hintLangs.join(",")}::${ratings.join(",")}`
      if (!force && this._infoCache && this._infoCache.has(cacheKey)) {
        return this._infoCache.get(cacheKey)
      }

      const mangaRes = await this._apiGet(`/manga/${id}`, {
        "includes[]": ["cover_art", "author", "artist"],
      })
      const manga = mangaRes && mangaRes.data
      if (!manga) throw new Error("未找到该作品信息")
      const attr = manga.attributes || {}

      const allRawChapters = []
      const feedLimit = 500
      for (let pageIdx = 0; pageIdx < 8; pageIdx++) {
        const feedParams = {
          limit: feedLimit,
          offset: pageIdx * feedLimit,
          "includes[]": ["scanlation_group"],
          "contentRating[]": ratings,
          "order[chapter]": "asc",
          includeExternalUrl: 0,
          includeEmptyPages: 0,
        }
        if (langFilter.length > 0) feedParams["translatedLanguage[]"] = langFilter
        const feedRes = await this._apiGet(`/manga/${id}/feed`, feedParams)
        const batch = Array.isArray(feedRes && feedRes.data) ? feedRes.data : []
        allRawChapters.push(...batch)
        const total = Number((feedRes && feedRes.total) || batch.length)
        if (allRawChapters.length >= total || batch.length < feedLimit) break
      }

      const byLang = new Map()
      for (const ch of allRawChapters) {
        const ca = (ch && ch.attributes) || {}
        if (ca.externalUrl || Number(ca.pages || 0) <= 0) continue
        const lang = String(ca.translatedLanguage || "unknown").toLowerCase()
        const rels = Array.isArray(ch.relationships) ? ch.relationships : []
        const grp = rels.find(r => r && r.type === "scanlation_group" && r.attributes && r.attributes.name)
        const groupName = grp ? String(grp.attributes.name).trim() : ""
        if (!byLang.has(lang)) byLang.set(lang, [])
        byLang.get(lang).push({
          id: ch.id,
          chapter: ca.chapter,
          volume: ca.volume,
          publishAt: ca.publishAt,
          name: this._formatChapterName(ca, lang, groupName),
        })
      }

      const langKeys = Array.from(byLang.keys()).sort((a, b) => {
        const ha = hintLangs.indexOf(a)
        const hb = hintLangs.indexOf(b)
        if (ha !== -1 || hb !== -1) {
          if (ha !== -1 && hb !== -1) return ha - hb
          return ha !== -1 ? -1 : 1
        }
        const ia = this._langOrder.indexOf(a)
        const ib = this._langOrder.indexOf(b)
        if (ia !== -1 && ib !== -1) return ia - ib
        if (ia !== -1) return -1
        if (ib !== -1) return 1
        return byLang.get(b).length - byLang.get(a).length
      })

      const chapters = []
      for (const lang of langKeys) {
        const groupLabel = this._langLabel[lang] || lang.toUpperCase()
        const sorted = this._sortChapters(byLang.get(lang))
        for (const item of sorted) {
          chapters.push({ id: item.id, name: item.name, group: groupLabel })
        }
      }

      let chapterNotice = ""
      let cachedChapterNotice = ""
      if (chapters.length === 0 && langFilter.length > 0) {
        const langLabel = this._chapterLangFilterLabel()
        const hasExternal = await this._hasExternalChapters(id, ratings, langFilter)
        if (hasExternal) {
          chapterNotice = `当前语言（${langLabel}）在 MangaDex 仅有官方外链，暂不支持站内直读，可在插件配置中切换其他语言`
          cachedChapterNotice = `「${langLabel}」仅有官方外链；当前显示其他语言缓存，可能无法及时更新`
        } else {
          chapterNotice = `当前语言筛选（${langLabel}）未找到章节，可在插件配置中调整语言`
          cachedChapterNotice = `未找到「${langLabel}」章节；当前显示其他语言缓存，可能无法及时更新`
        }
      } else if (chapters.length === 0) {
        const hasExternal = await this._hasExternalChapters(id, ratings, [])
        if (hasExternal) {
          chapterNotice = "该作品在 MangaDex 仅有官方外链章节，暂不支持站内直读"
        }
      } else if (hintLangs.length > 0 && hintLangs.every(l => !byLang.has(l))) {
        const hintLabel = this._formatLangListLabel(hintLangs)
        const hasExternal = await this._hasExternalChapters(id, ratings, hintLangs)
        chapterNotice = hasExternal
          ? `该作品的「${hintLabel}」在 MangaDex 仅有官方外链（无法站内直读），以下展示其他语言章节`
          : `该作品暂无「${hintLabel}」站内可读章节，以下展示其他语言章节`
      }

      const authors = this._extractAuthors(manga)
      const details = new ComicDetails({
        id: manga.id,
        title: this._pickMangaTitle(attr, manga.id, preferredLang, ""),
        subtitle: authors.join(" / "),
        author: authors.join(" / "),
        cover: this._extractCover(manga),
        description: this._pickLocalizedMap(attr.description, "", preferredLang),
        tags: this._extractTags(attr, preferredLang),
        status: this._statusLabel[attr.status] || attr.status || "",
        updateTime: attr.updatedAt ? String(attr.updatedAt).slice(0, 10) : "",
        url: `${this._siteOrigin()}/title/${manga.id}`,
        chapters,
        ...(chapterNotice ? { chapterNotice } : {}),
        ...(cachedChapterNotice ? { cachedChapterNotice } : {}),
      })
      if (this._infoCache) {
        if (this._infoCache.size >= 100) {
          const oldest = this._infoCache.keys().next().value
          if (oldest !== undefined) this._infoCache.delete(oldest)
        }
        this._infoCache.set(cacheKey, details)
      }
      return details
    },

    loadEp: async (_comicId, epId) => {
      const data = await this._apiGet(`/at-home/server/${epId}`, { forcePort443: "true" })
      const baseUrl = String((data && data.baseUrl) || "").replace(/\/+$/, "")
      const ch = (data && data.chapter) || {}
      const hash = ch.hash
      if (!baseUrl || !hash) throw new Error("章节图片服务器返回异常")

      const preferSaver = this.loadSetting("imageQuality") === "data-saver"
      const files = (preferSaver && Array.isArray(ch.dataSaver) && ch.dataSaver.length > 0)
        ? ch.dataSaver
        : (Array.isArray(ch.data) ? ch.data : [])
      const mode = (preferSaver && Array.isArray(ch.dataSaver) && ch.dataSaver.length > 0)
        ? "data-saver"
        : "data"

      const images = files.map(f => `${baseUrl}/${mode}/${hash}/${f}`)
      return { images }
    },

    onImageLoad: async (url) => new ImageLoadingConfig({
      url,
      headers: {
        Referer: `${this._siteOrigin()}/`,
      },
    }),
  }
}
