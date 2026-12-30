/* © 2026 CatTomato · 猫子爱吃洋柿子 · 全平台全接口零丢弃聚合层
 * 所有后端 × 所有档位返回的全部直链一律列出，只按完整 URL 去重；
 * 大小按「接口字段 → CORS Range 实测 → 跨域 audio 时长估算 → 0」顺序获取，
 * 绝不因跨域读不到大小而删行；结果严格按文件大小由大到小排列。
 */
(function (root) {
  const H = root.MusicHub || {};
  const JX = root.JXSources || {};

  const JX_KEY = { netease: "wy", qq: "tx", kugou: "kg", kuwo: "kw", migu: "mg" };
  const QUALITY_HINT = {
    "128k": 128, "192k": 192, "320k": 320, "HQ": 320, "MQ": 192, "LQ": 128,
    "标准": 128, "高品": 320, "普通": 192, "SQ": 900, "无损": 900,
    "flac": 900, "flac24bit": 1600, "hires": 1800, "atmos": 768,
    "atmos_plus": 1536, "master": 3000, "母带": 3000
  };

  function forceHttps(u) {
    return String(u || "").replace(/^http:\/\//i, "https://");
  }

  // 跨域媒体元素可读 duration（不设 crossOrigin 即不触发 CORS 拦截），用于估算大小
  let audioSlots = 0;
  const audioQueue = [];
  function pumpAudio() {
    while (audioSlots < 8 && audioQueue.length) {
      const job = audioQueue.shift();
      audioSlots++;
      job().finally(() => { audioSlots--; pumpAudio(); });
    }
  }
  function probeAudioDuration(url, ms = 1500) {
    return new Promise((resolve) => {
      const AudioCtor = root.Audio || (root.document && root.document.createElement && (() => {
        try { return root.document.createElement("audio"); } catch { return null; }
      })());
      if (!AudioCtor) { resolve(0); return; }
      const job = () => new Promise((done) => {
        let a;
        try {
          a = typeof AudioCtor === "function" ? new AudioCtor() : AudioCtor;
        } catch { done(0); return; }
        let finished = false;
        const t = setTimeout(() => finish(0), ms);
        function finish(v) {
          if (finished) return;
          finished = true;
          clearTimeout(t);
          a.onloadedmetadata = null;
          a.onerror = null;
          try { a.removeAttribute("src"); a.load(); } catch {}
          done(v);
        }
        a.onloadedmetadata = () => {
          const d = Number(a.duration);
          finish(Number.isFinite(d) && d > 0 ? d : 0);
        };
        a.onerror = () => finish(0);
        try {
          a.preload = "metadata";
          a.src = url;
        } catch { finish(0); }
      });
      audioQueue.push(job);
      pumpAudio();
    });
  }

  // 返回非负大小；拿不到就 0，绝不删行
  async function inspect(url, hintQuality, durHint = 0, sizeHint = 0) {
    const u = forceHttps(url);
    const k = QUALITY_HINT[String(hintQuality || "")] || 0;
    if (Number(sizeHint) > 0) {
      return {
        url: u, size: Number(sizeHint), spec: "[接口标注] " + (hintQuality || "未知档位"),
        dur: Number(durHint) || 0, kbps: k, verified: false, estimated: false
      };
    }
    try {
      const r = await Promise.race([
        H.inspectAudio(u, 0, durHint || 0),
        new Promise((res) => setTimeout(() => res(null), 9000))
      ]);
      if (r && r.ok === false) {
        return { url: u, size: 0, spec: r.spec || "[未验真·非音频响应]", dur: 0, kbps: 0, verified: false };
      }
      if (r && r.size > 0) {
        return {
          url: u, size: r.size, spec: r.spec || "", dur: r.dur || 0,
          kbps: r.kbps || 0, verified: true, estimated: false
        };
      }
    } catch {}
    // 跨域读不到文件头：试 audio 时长估算，仍失败则保留 size=0 的裸直链
    const dur = await probeAudioDuration(u);
    if (dur > 0 && k > 0) {
      const est = Math.round(dur * k * 1000 / 8);
      return {
        url: u, size: est, spec: "[估算·约" + k + "kbps] " + (hintQuality || ""),
        dur, kbps: k, verified: false, estimated: true
      };
    }
    return {
      url: u, size: 0,
      spec: k ? "[跨域不可读大小] 约" + k + "kbps · " + hintQuality : "[跨域不可读大小] 点击直下",
      dur: Number(durHint) || 0, kbps: k, verified: false, estimated: false
    };
  }

  // 按完整 URL 去重，合并来源标签；绝不按大小/规格合并或过滤
  function dedupeByUrl(rows) {
    const map = new Map();
    for (const r of rows) {
      if (!r || !r.url) continue;
      const u = forceHttps(r.url);
      const prev = map.get(u);
      if (!prev) {
        map.set(u, Object.assign({}, r, { url: u }));
        continue;
      }
      const srcs = [];
      for (const s of [prev.source, r.source]) {
        if (!s) continue;
        for (const one of String(s).split(" + ")) {
          if (one && !srcs.includes(one)) srcs.push(one);
        }
      }
      prev.source = srcs.join(" + ");
      if (!prev.size && r.size) { prev.size = r.size; prev.spec = r.spec || prev.spec; prev.kbps = r.kbps || prev.kbps; }
      if (!prev.spec && r.spec) prev.spec = r.spec;
      if (!prev.kbps && r.kbps) prev.kbps = r.kbps;
      if (!prev.dur && r.dur) prev.dur = r.dur;
      if (r.ekey && !prev.ekey) { prev.ekey = r.ekey; prev.master = true; }
    }
    return Array.from(map.values());
  }

  // 社区公开音源（独立沙箱）全档位并发取链，同样零筛选
  async function extraRows(platform, info) {
    const E = root.ExtraSources;
    if (!E || !E.allUrls) return [];
    const key = JX_KEY[platform];
    const qualities = (JX && JX.MUSIC_QUALITY && JX.MUSIC_QUALITY[key]) || ["128k", "320k", "flac"];
    const jobs = qualities.map((q) =>
      E.allUrls(key, info, q)
        .then((list) => (list || []).map((it) => ({
          url: it.url,
          source: "扩展音源 · " + it.name + " (" + it.quality + ")",
          _quality: it.quality
        })))
        .catch(() => [])
    );
    const all = Promise.all(jobs).then((arr) => arr.flat());
    const timer = new Promise((r) => setTimeout(() => r([]), 10000));
    return Promise.race([all, timer]);
  }

  async function mapLimit(items, limit, fn) {
    const out = new Array(items.length);
    let idx = 0;
    const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (idx < items.length) {
        const i = idx++;
        out[i] = await fn(items[i]);
      }
    });
    await Promise.all(workers);
    return out;
  }

  // 某平台全部后端 × 全部档位，一条不删
  async function jxRows(platform, info) {
    const key = JX_KEY[platform];
    if (!JX || !JX.collectAllUrls || !key) return [];
    const fullInfo = Object.assign({}, info);
    if (fullInfo.songmid == null) fullInfo.songmid = fullInfo.id || fullInfo.hash || "";
    if (fullInfo.id == null) fullInfo.id = fullInfo.songmid || fullInfo.hash || "";
    if (fullInfo.hash == null) fullInfo.hash = fullInfo.songmid || fullInfo.id || "";
    const [jxList, ext] = await Promise.all([
      JX.collectAllUrls(key, fullInfo).catch(() => []),
      extraRows(platform, fullInfo).catch(() => [])
    ]);
    const list = jxList || [];
    const combined = (Array.isArray(list) ? list : []).concat(Array.isArray(ext) ? ext : []);
    if (!combined.length) return [];
    const byUrl = dedupeByUrl(combined.map((item) => ({
      url: item.url,
      size: Number(item.size) || 0,
      dur: Number(item.dur) || 0,
      source: "全接口 · " + item.name + " (" + item.quality + ")",
      _quality: item.quality
    })));
    const rows = await mapLimit(byUrl, 10, async (item) => {
      const ins = await inspect(item.url, item._quality, item.dur, item.size);
      delete item._quality;
      return Object.assign(item, {
        size: ins.size,
        spec: ins.spec,
        kbps: ins.kbps || item.kbps || 0,
        dur: ins.dur || item.dur || 0
      });
    });
    return rows;
  }

  // 合并现有通道结果 + 全接口聚合结果，按 URL 去重，按大小由大到小
  async function merge(platform, info, existingRows) {
    const base = Array.isArray(existingRows) ? existingRows.filter((r) => r && r.url) : [];
    const extra = await Promise.race([
      jxRows(platform, info).catch(() => []),
      new Promise((r) => setTimeout(() => r([]), 18000))
    ]);
    const out = dedupeByUrl(base.concat(extra));
    return H.qualitySort ? H.qualitySort(out) : out.sort((a, b) => (Number(b.size) || 0) - (Number(a.size) || 0));
  }

  root.AllSources = {
    jxRows,
    merge,
    inspect,
    probeAudioDuration,
    dedupeByUrl,
    backendCount: JX.backendCount || {},
    totalBackends: Object.values(JX.backendCount || {}).reduce((a, b) => a + b, 0)
  };
})(window);
