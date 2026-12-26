// MangaBZ V2 Gamanga 原生完全版插件
// 设计约束：
// 1. 搜索严格按 mh-item 条目块提取 mid/标题/封面，杜绝按 <a> 粒度提取导致的「有封面没文字」。
// 2. 详情页章节限定 detail-list-form-item 并按 cid 去重（避免与开始阅读按钮区重复导致 UI 崩溃），
//    再由新话在前翻转为阅读正序。
// 3. chapterimage.ashx 返回 Dean Edwards JS Packer 混淆脚本：纯 JS 正则 + 词表替换安全解包，
//    严禁使用 eval / new Function 解析任何站点返回文本。
// 4. 服务端每批返回 2 页且超界会夹取到末页：仅在观测到末页夹取或严格大于已知最大页号的空批边界
//    且 1..lastPage 连续无缺失时返回成功，中段失败批次会自动补查并最多刷新一次签名。
// 5. image.mangabz.com 强制校验 Referer: {origin}/m{epId}/；封面走宿主 coverRefererRequired 零开销附头。

class MangaBzSource extends ComicSource {
  name = "G-MangaBZ";
  key = "g-mangabz";
  version = "2.0.0";
  minAppVersion = "1.0.0";
  url = "https://www.mangabz.com";

  settings = {
    batchConcurrency: {
      title: "取图批次并发数",
      type: "select",
      default: "6",
      options: [
        { value: "4", text: "4 批（8 页/轮，稳妥）" },
        { value: "6", text: "6 批（12 页/轮，推荐）" },
        { value: "8", text: "8 批（16 页/轮，高速）" },
      ],
      description: "控制每轮并发探测 chapterimage.ashx 的批次数（每批返回 2 页）。",
    },
    clearCache: {
      title: "内存缓存维护",
      type: "callback",
      buttonText: "清空缓存",
      description: "立即清空本插件缓存的漫画详情。",
      callback: () => {
        this._detailCache.clear();
        return "已清空 MangaBZ 插件内存缓存";
      },
    },
  };

  capabilities = {
    requiresBrowser: false,
    strictGuard: false,
    coverRefererRequired: true,
    downloadSupported: true,
    maxParallelChapters: 2,
    maxParallelPages: 4,
    detailAutoRefreshCooldownMs: 300000,
    matchDomainHints: ["mangabz.com", "image.mangabz.com"],
    browserAllowedDomains: ["mangabz.com"],
    mangaUrlTemplate: "/{id}bz/",
    searchUrlTemplate: "/search?title={keyword}",
    rateLimit: {
      api: { capacity: 8, refillPerSec: 4, minJitterMs: 15, maxJitterMs: 50 },
      cover: { capacity: 20, refillPerSec: 10, minJitterMs: 0, maxJitterMs: 0 },
      image: { capacity: 10, refillPerSec: 6, minJitterMs: 10, maxJitterMs: 30 },
    },
  };

  static _DEFAULT_ORIGIN = "https://www.mangabz.com";
  static _MAX_PAGES = 999;
  static _MAX_ROUNDS = 100;
  static _PACKER_RE =
    /eval\(function\(p,a,c,k,e,d\)\{[\s\S]*?\}\('([\s\S]*?)',(\d+),(\d+),'([\s\S]*?)'\.split\('\|'\),0,\{\}\)\)/;

  _detailCache = new Map();

  _resolveOrigin() {
    const custom = String(this.loadSetting("baseUrl") || "").trim().replace(/\/+$/, "");
    if (/^https?:\/\/[^\s/]+/i.test(custom)) {
      return custom.replace(/^(https?:\/\/[^/]+).*$/i, "$1");
    }
    return MangaBzSource._DEFAULT_ORIGIN;
  }

  _batchConcurrency() {
    const n = Number(this.loadSetting("batchConcurrency") || 6);
    if (n === 4 || n === 6 || n === 8) return n;
    return 6;
  }

  _stripTags(raw) {
    return String(raw || "")
      .replace(/<[^>]+>/g, "")
      .replace(/&nbsp;/gi, " ")
      .replace(/&amp;/gi, "&")
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">")
      .replace(/&quot;/gi, '"')
      .replace(/&#39;/gi, "'")
      .replace(/\s+/g, " ")
      .trim();
  }

  _absUrl(raw, origin) {
    const s = String(raw || "").trim();
    if (!s || /^(?:data|blob|javascript|file):/i.test(s)) return "";
    if (/^https?:\/\//i.test(s)) return s;
    if (s.startsWith("//")) return "https:" + s;
    if (s.startsWith("/")) return origin + s;
    return origin + "/" + s;
  }

  async _fetchText(path, referer) {
    const origin = this._resolveOrigin();
    const res = await Network.get(origin + path, {
      Referer: referer || origin + "/",
      Accept: "text/html,application/xhtml+xml,text/plain,*/*",
    });
    const status = Number((res && res.status) || 0);
    if (status === 404) {
      const err = new Error("MangaBZ HTTP 404: " + path);
      err._httpStatus = 404;
      throw err;
    }
    if (status < 200 || status >= 300) {
      throw new Error("MangaBZ 请求失败（HTTP " + status + "）：" + path);
    }
    return String((res && res.body) || "");
  }

  _parseListItems(html, origin) {
    const src = String(html || "");
    const seen = new Set();
    const out = [];
    const itemRe = /class="mh-item"[^>]*>([\s\S]*?)<\/li>/gi;
    let match;
    while ((match = itemRe.exec(src)) !== null) {
      const block = match[1];
      const midMatch = /href="\/(\d+)bz\/"/i.exec(block);
      if (!midMatch) continue;
      const mid = midMatch[1];
      if (seen.has(mid)) continue;

      const titleMatch =
        /class="title"[^>]*>\s*<a[^>]*>([\s\S]*?)<\/a>/i.exec(block) ||
        /<h2[^>]*>\s*<a[^>]*>([\s\S]*?)<\/a>/i.exec(block);
      if (!titleMatch) continue;
      const title = this._stripTags(titleMatch[1]);
      if (!title) continue;

      const coverMatch =
        /class="mh-cover"[^>]*src="([^"]+)"/i.exec(block) ||
        /<img[^>]*src="([^"]+)"/i.exec(block);
      const cover = coverMatch ? this._absUrl(coverMatch[1], origin) : "";
      seen.add(mid);
      out.push(new Comic({ id: mid, title: title, cover: cover }));
    }
    return out;
  }

  _classifyGroup(name) {
    const t = String(name || "").trim();
    if (/单行本|單行本|全一册|全一冊|第\s*[0-9一二三四五六七八九十百千万.]+\s*卷|\bvol(?:ume)?\.?\s*\d+/i.test(t)) {
      return "单行本";
    }
    if (/番外|特别篇|特別篇|外传|外傳|附录|附錄|特典|后记|後記|短篇|extra|special|omake|oneshot/i.test(t)) {
      return "番外";
    }
    return "连载";
  }

  _parsePackerIndex(token, radix) {
    if (radix <= 36) {
      const n = parseInt(token, radix);
      return Number.isFinite(n) ? n : null;
    }
    let acc = 0;
    for (let i = 0; i < token.length; i++) {
      const code = token.charCodeAt(i);
      let digit = -1;
      if (code >= 48 && code <= 57) digit = code - 48;
      else if (code >= 97 && code <= 122) digit = 10 + (code - 97);
      else if (code >= 65 && code <= 90) digit = 36 + (code - 65);
      else return null;
      if (digit >= radix) return null;
      acc = acc * radix + digit;
      if (acc > 2147483647) return null;
    }
    return acc;
  }

  _unpackJsPacker(src) {
    const m = MangaBzSource._PACKER_RE.exec(String(src || ""));
    if (!m) return null;
    const payload = m[1];
    const radix = parseInt(m[2], 10);
    if (!Number.isFinite(radix) || radix < 2 || radix > 62) return null;
    const dict = m[4].split("|");
    return payload.replace(/\b\w+\b/g, (token) => {
      const idx = this._parsePackerIndex(token, radix);
      const rep = idx !== null && idx >= 0 && idx < dict.length ? dict[idx] : "";
      return rep ? rep : token;
    }).replace(/\\'/g, "'").replace(/\\"/g, '"');
  }

  _parseViewSign(html) {
    const src = String(html || "");
    const numPick = (name) => {
      const re = new RegExp(name + "=([0-9]+)");
      const m = re.exec(src);
      return m ? m[1] : "";
    };
    const strPick = (name) => {
      const re = new RegExp(name + '="([^"]*)"');
      const m = re.exec(src);
      return m ? m[1] : "";
    };
    const cid = numPick("MANGABZ_CID");
    const mid = numPick("MANGABZ_MID");
    const dt = strPick("MANGABZ_VIEWSIGN_DT");
    const sign = strPick("MANGABZ_VIEWSIGN");
    if (!cid || !mid || !dt || !sign) return null;
    return { cid: cid, mid: mid, dt: dt, sign: sign };
  }

  _parseImageBatch(text) {
    const js = this._unpackJsPacker(text);
    if (!js) return [];
    const pixM = /pix\s*=\s*"([^"]+)"/.exec(js);
    const cidM = /cid\s*=\s*(\d+)/.exec(js);
    const keyM = /key\s*=\s*'([^']*)'/.exec(js) || /key=([0-9a-fA-F]{8,})/.exec(js);
    const arrM = /pvalue\s*=\s*\[([^\]]*)\]/.exec(js);
    if (!pixM || !cidM || !keyM || !arrM) return [];

    const pix = pixM[1];
    const query = "?cid=" + cidM[1] + "&key=" + keyM[1] + "&uk=";
    const out = [];
    const fileRe = /"([^"]+)"/g;
    let fm;
    while ((fm = fileRe.exec(arrM[1])) !== null) {
      const file = fm[1];
      const pageM = /\/(\d+)_/.exec(file);
      if (!pageM) continue;
      const page = parseInt(pageM[1], 10);
      if (!Number.isFinite(page) || page < 1) continue;
      const url = pix + file + query;
      if (/^https?:\/\//i.test(url)) out.push({ page: page, url: url });
    }
    out.sort((a, b) => a.page - b.page);
    return out;
  }

  async _loadViewSign(epId) {
    try {
      const html = await this._fetchText("/m" + encodeURIComponent(epId) + "-p1");
      return this._parseViewSign(html);
    } catch (err) {
      if (err && err._httpStatus === 404) return null;
      return null;
    }
  }

  async _loadImageBatch(epId, start, sign, origin) {
    const path =
      "/m" + encodeURIComponent(epId) + "/chapterimage.ashx" +
      "?cid=" + encodeURIComponent(sign.cid) +
      "&page=" + start +
      "&key=&_cid=" + encodeURIComponent(sign.cid) +
      "&_mid=" + encodeURIComponent(sign.mid) +
      "&_dt=" + encodeURIComponent(sign.dt) +
      "&_sign=" + encodeURIComponent(sign.sign);
    try {
      const text = await this._fetchText(path, origin + "/m" + encodeURIComponent(epId));
      return this._parseImageBatch(text);
    } catch (err) {
      if (err && err._httpStatus === 404) return [];
      return null;
    }
  }

  _maxPageOf(map) {
    let max = 0;
    for (const k of map.keys()) {
      if (k > max) max = k;
    }
    return max;
  }

  async _collectPages(epId, origin) {
    let sign = await this._loadViewSign(epId);
    if (!sign) {
      throw new Error("MangaBZ 未获取到章节签名（可能章节已失效或站点改版）");
    }

    const found = new Map();
    const concurrency = this._batchConcurrency();
    let next = 1;
    let rounds = 0;
    let endEvidence = false;
    let refreshedSign = false;

    const fetchStarts = async (starts, activeSign) => {
      return Promise.all(
        starts.map(async (start) => {
          const batch = await this._loadImageBatch(epId, start, activeSign, origin);
          return { start: start, batch: batch };
        }),
      );
    };

    while (!endEvidence && next <= MangaBzSource._MAX_PAGES && rounds++ < MangaBzSource._MAX_ROUNDS) {
      const batchStarts = [];
      for (let i = 0; i < concurrency; i++) {
        const s = next + i * 2;
        if (s <= MangaBzSource._MAX_PAGES) batchStarts.push(s);
      }
      if (batchStarts.length === 0) break;

      const results = await fetchStarts(batchStarts, sign);
      let anySuccess = false;
      let roundMaxPage = 0;
      let clampEndEvidence = false;

      for (let i = 0; i < results.length; i++) {
        const r = results[i];
        if (!Array.isArray(r.batch) || r.batch.length === 0) continue;
        anySuccess = true;
        let batchMax = 0;
        for (let j = 0; j < r.batch.length; j++) {
          const ref = r.batch[j];
          if (ref.page >= 1) found.set(ref.page, ref.url);
          if (ref.page > batchMax) batchMax = ref.page;
        }
        if (batchMax > roundMaxPage) roundMaxPage = batchMax;
        if (batchMax < r.start) clampEndEvidence = true;
      }

      const knownMaxPage = Math.max(roundMaxPage, this._maxPageOf(found));
      const failedStarts = [];
      let minEmptyStart = null;
      for (let i = 0; i < results.length; i++) {
        const r = results[i];
        if (r.batch === null) {
          failedStarts.push(r.start);
        } else if (r.batch.length === 0) {
          if (r.start > knownMaxPage) {
            anySuccess = true;
            if (minEmptyStart === null || r.start < minEmptyStart) minEmptyStart = r.start;
          } else {
            failedStarts.push(r.start);
          }
        }
      }

      if (!anySuccess) {
        if (!refreshedSign) {
          refreshedSign = true;
          const nextSign = await this._loadViewSign(epId);
          if (!nextSign) throw new Error("MangaBZ 章节签名刷新失败，请重试");
          sign = nextSign;
          continue;
        }
        throw new Error("MangaBZ 章节页表获取中断（已获取 " + found.size + " 页），请重试");
      }

      if (clampEndEvidence) endEvidence = true;
      if (minEmptyStart !== null) {
        let pendingEarlier = failedStarts.filter((s) => s < minEmptyStart).sort((a, b) => a - b);
        let earlierAttempt = 0;
        while (pendingEarlier.length > 0 && earlierAttempt < 2) {
          const retryResults = await fetchStarts(pendingEarlier, sign);
          const stillFailed = [];
          let recovered = false;
          for (let i = 0; i < retryResults.length; i++) {
            const rr = retryResults[i];
            if (Array.isArray(rr.batch) && rr.batch.length > 0) {
              for (let j = 0; j < rr.batch.length; j++) {
                const ref = rr.batch[j];
                if (ref.page >= 1 && !found.has(ref.page)) recovered = true;
                if (ref.page >= 1) found.set(ref.page, ref.url);
              }
            } else if (Array.isArray(rr.batch) && rr.batch.length === 0) {
              if (rr.start <= this._maxPageOf(found)) stillFailed.push(rr.start);
            } else {
              stillFailed.push(rr.start);
            }
          }
          pendingEarlier = stillFailed;
          if (pendingEarlier.length > 0 && !recovered && !refreshedSign) {
            refreshedSign = true;
            const nextSign = await this._loadViewSign(epId);
            if (nextSign) sign = nextSign;
          }
          earlierAttempt++;
        }
        if (pendingEarlier.length > 0) {
          throw new Error(
            "MangaBZ 章节页表存在未恢复前置批次（第 " + pendingEarlier.slice(0, 5).join(",") + " 页起始），请重试",
          );
        }
        if (minEmptyStart > this._maxPageOf(found)) {
          // 二次确认边界，防止中段瞬时 404 静默截断章节页表
          const probeStarts = [minEmptyStart];
          if (minEmptyStart + 2 <= MangaBzSource._MAX_PAGES) {
            probeStarts.push(minEmptyStart + 2);
          }
          const confirmRes = await fetchStarts(probeStarts, sign);
          let reopened = false;
          for (let i = 0; i < confirmRes.length; i++) {
            const cr = confirmRes[i];
            if (Array.isArray(cr.batch) && cr.batch.length > 0) {
              reopened = true;
              let cMax = 0;
              for (let j = 0; j < cr.batch.length; j++) {
                const ref = cr.batch[j];
                if (ref.page >= 1) found.set(ref.page, ref.url);
                if (ref.page > cMax) cMax = ref.page;
              }
              if (cMax > roundMaxPage) roundMaxPage = cMax;
              if (cMax < cr.start) clampEndEvidence = true;
            } else if (cr.batch === null) {
              reopened = true;
            }
          }
          if (clampEndEvidence || !reopened) {
            endEvidence = true;
          }
        }
      }

      if (endEvidence) break;
      const highest = this._maxPageOf(found);
      if (roundMaxPage <= 0 || highest < next) {
        endEvidence = true;
        break;
      }
      next = Math.max(next + batchStarts.length * 2, highest + 1);
    }

    if (found.size === 0) {
      throw new Error("MangaBZ 未解析到章节图片，请重试");
    }
    if (!endEvidence) {
      throw new Error("MangaBZ 章节页表未到达末页（已获取 " + found.size + " 页），请重试");
    }

    let retryAttempt = 0;
    while (retryAttempt < 2) {
      const lastPage = this._maxPageOf(found);
      const missing = [];
      for (let p = 1; p <= lastPage; p++) {
        if (!found.has(p)) missing.push(p);
      }
      if (missing.length === 0) break;

      const retryStarts = [];
      let idx = 0;
      while (idx < missing.length) {
        const p = missing[idx];
        retryStarts.push(p);
        idx += idx + 1 < missing.length && missing[idx + 1] === p + 1 ? 2 : 1;
      }
      const retryResults = await fetchStarts(retryStarts, sign);
      let recovered = false;
      for (let i = 0; i < retryResults.length; i++) {
        const batch = retryResults[i].batch;
        if (!Array.isArray(batch)) continue;
        for (let j = 0; j < batch.length; j++) {
          const ref = batch[j];
          if (ref.page >= 1 && ref.page <= lastPage && !found.has(ref.page)) {
            recovered = true;
          }
          if (ref.page >= 1 && ref.page <= lastPage) {
            found.set(ref.page, ref.url);
          }
        }
      }
      if (!recovered && !refreshedSign) {
        refreshedSign = true;
        const nextSign = await this._loadViewSign(epId);
        if (nextSign) sign = nextSign;
      }
      retryAttempt++;
    }

    const finalLastPage = this._maxPageOf(found);
    const stillMissing = [];
    for (let p = 1; p <= finalLastPage; p++) {
      if (!found.has(p)) stillMissing.push(p);
    }
    if (stillMissing.length > 0) {
      throw new Error(
        "MangaBZ 章节页表不完整（已获取 " + found.size + "/" + finalLastPage +
          " 页，缺少第 " + stillMissing.slice(0, 5).join(",") + " 页），请重试",
      );
    }

    const referer = origin + "/m" + encodeURIComponent(epId) + "/";
    const images = [];
    for (let p = 1; p <= finalLastPage; p++) {
      images.push({
        url: found.get(p),
        referer: referer,
        headers: { Referer: referer },
      });
    }
    return images;
  }

  async _loadDiscoverList(path, page) {
    const p = Math.max(1, Number(page || 1));
    const origin = this._resolveOrigin();
    const html = await this._fetchText(path);
    const comics = this._parseListItems(html, origin);
    const hasNext =
      html.indexOf("-p" + (p + 1) + "/") !== -1 || comics.length >= 12;
    return {
      comics: comics,
      hasMore: comics.length > 0 && hasNext,
      maxPage: comics.length > 0 && hasNext ? p + 1 : p,
    };
  }

  discover = {
    tabs: [
      {
        id: "hot",
        title: "人气榜",
        supportsPagination: true,
        load: async (page) => {
          const p = Math.max(1, Number(page || 1));
          const path = p === 1 ? "/manga-list-0-0-10/" : "/manga-list-0-0-10-p" + p + "/";
          return this._loadDiscoverList(path, p);
        },
      },
      {
        id: "latest",
        title: "最近更新",
        supportsPagination: true,
        load: async (page) => {
          const p = Math.max(1, Number(page || 1));
          const path = p === 1 ? "/manga-list-0-0-2/" : "/manga-list-0-0-2-p" + p + "/";
          return this._loadDiscoverList(path, p);
        },
      },
      {
        id: "category",
        title: "题材筛选",
        supportsPagination: true,
        filters: [
          {
            key: "tag",
            label: "题材",
            default: "0",
            options: [
              { value: "0", label: "全部" },
              { value: "31", label: "热血" },
              { value: "26", label: "恋爱" },
              { value: "1", label: "校园" },
              { value: "2", label: "冒险" },
              { value: "25", label: "科幻" },
              { value: "11", label: "生活" },
              { value: "17", label: "悬疑" },
              { value: "15", label: "魔法" },
              { value: "34", label: "运动" },
            ],
          },
          {
            key: "status",
            label: "状态",
            default: "0",
            options: [
              { value: "0", label: "全部" },
              { value: "1", label: "连载中" },
              { value: "2", label: "已完结" },
            ],
          },
          {
            key: "sort",
            label: "排序",
            default: "10",
            options: [
              { value: "10", label: "人气" },
              { value: "2", label: "更新时间" },
            ],
          },
        ],
        load: async (page, filters) => {
          const p = Math.max(1, Number(page || 1));
          const tag = /^\d+$/.test(String((filters && filters.tag) || "0")) ? String(filters.tag || "0") : "0";
          const status = /^(0|1|2)$/.test(String((filters && filters.status) || "0")) ? String(filters.status || "0") : "0";
          const sort = /^(2|10)$/.test(String((filters && filters.sort) || "10")) ? String(filters.sort || "10") : "10";
          const path = p === 1
            ? "/manga-list-" + tag + "-" + status + "-" + sort + "/"
            : "/manga-list-" + tag + "-" + status + "-" + sort + "-p" + p + "/";
          return this._loadDiscoverList(path, p);
        },
      },
    ],
  };

  search = {
    load: async (keyword, _options, page) => {
      const kw = String(keyword || "").trim();
      const p = Math.max(1, Number(page || 1));
      if (!kw) return { comics: [], hasMore: false, maxPage: 1 };
      const origin = this._resolveOrigin();
      const html = await this._fetchText("/search?title=" + encodeURIComponent(kw));
      const all = this._parseListItems(html, origin);
      const size = 20;
      const start = (p - 1) * size;
      const slice = all.slice(start, start + size);
      return {
        comics: slice,
        hasMore: start + size < all.length,
        maxPage: Math.max(1, Math.ceil(all.length / size)),
      };
    },
  };

  comic = {
    loadInfo: async (id, forceRefresh) => {
      const mid = String(id || "").trim();
      if (!mid) throw new Error("MangaBZ 漫画 ID 为空");
      const origin = this._resolveOrigin();
      const cacheKey = origin + "|" + mid;
      if (!forceRefresh) {
        const cached = this._detailCache.get(cacheKey);
        if (cached && Date.now() - cached.ts <= 300000) return cached.value;
      }

      const html = await this._fetchText("/" + encodeURIComponent(mid) + "bz/");
      const titleM =
        /class="detail-info-title"[^>]*>\s*([^<]+?)\s*</i.exec(html) ||
        /<h1[^>]*>([^<]+)<\/h1>/i.exec(html) ||
        /<title>([^<]+)/i.exec(html);
      if (!titleM) throw new Error("MangaBZ 详情页未找到标题：" + mid);
      const title = this._stripTags(titleM[1]).split("_")[0].replace(/(?:漫画|漫畫)$/, "").trim();

      const coverTagM = /<img[^>]*class="[^"]*detail-info-cover[^"]*"[^>]*>/i.exec(html);
      const coverSrcM = coverTagM
        ? /src="([^"]+)"/i.exec(coverTagM[0])
        : /<img[^>]+(?:src|data-src)="([^"]+)"[^>]*>/i.exec(html);
      const cover = coverSrcM ? this._absUrl(coverSrcM[1], origin) : "";

      const authorM = /作者[：:]\s*<\/[^>]+>\s*<[^>]+>([^<]+)/i.exec(html);
      const author = authorM ? this._stripTags(authorM[1]) : "";

      const statusM = /狀態[：:]\s*<\/[^>]+>\s*<[^>]+>([^<]+)|状态[：:]\s*<\/[^>]+>\s*<[^>]+>([^<]+)/i.exec(html);
      const status = statusM ? this._stripTags(statusM[1] || statusM[2] || "") : "";

      const descM = /class="detail-info-content"[^>]*>([\s\S]*?)<\/p>/i.exec(html);
      const description = descM ? this._stripTags(descM[1]) : "";

      const tags = [];
      const tagRe = /class="item"[^>]*>([^<]+)<\/span>/gi;
      let tm;
      while ((tm = tagRe.exec(html)) !== null) {
        const t = this._stripTags(tm[1]);
        if (t && tags.indexOf(t) === -1) tags.push(t);
      }

      const seen = new Set();
      const rawChapters = [];
      const anchorRe = /<a\b([^>]*href="\/m(\d+)\/"[^>]*)>([^<]+)/gi;
      let am;
      while ((am = anchorRe.exec(html)) !== null) {
        if (!/detail-list-form-item/i.test(am[1])) continue;
        const cid = am[2];
        if (seen.has(cid)) continue;
        seen.add(cid);
        const name = this._stripTags(am[3]);
        if (!name) continue;
        rawChapters.push({ id: cid, name: name, group: this._classifyGroup(name) });
      }
      if (rawChapters.length === 0) {
        const fallbackRe = /<a\b[^>]*href="\/m(\d+)\/"[^>]*>([^<]+)/gi;
        while ((am = fallbackRe.exec(html)) !== null) {
          const cid = am[1];
          if (seen.has(cid)) continue;
          const name = this._stripTags(am[2]);
          if (!name || /^(?:開始閱讀|开始阅读)$/.test(name)) continue;
          seen.add(cid);
          rawChapters.push({ id: cid, name: name, group: this._classifyGroup(name) });
        }
      }
      rawChapters.reverse();

      const details = new ComicDetails({
        id: mid,
        title: title,
        cover: cover,
        author: author,
        status: status,
        description: description,
        tags: tags,
        chapters: rawChapters,
      });

      if (this._detailCache.size >= 40) {
        const oldest = this._detailCache.keys().next().value;
        if (oldest !== undefined) this._detailCache.delete(oldest);
      }
      this._detailCache.set(cacheKey, { ts: Date.now(), value: details });
      return details;
    },

    loadEp: async (_comicId, epId) => {
      const cid = String(epId || "").trim();
      if (!cid) throw new Error("MangaBZ 章节 ID 为空");
      const origin = this._resolveOrigin();
      const images = await this._collectPages(cid, origin);
      return { images: images };
    },

    onImageLoad: async (url, _comicId, epId) => {
      const origin = this._resolveOrigin();
      const ep = String(epId || "").trim();
      const referer = ep ? origin + "/m" + encodeURIComponent(ep) + "/" : origin + "/";
      return new ImageLoadingConfig({
        url: url,
        headers: {
          Referer: referer,
          Accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
        },
      });
    },
  };
}
