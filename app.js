/* ============================================================
   HARON AUDIO PLAYER - TỐI ƯU HIỆU NĂNG & TIẾN ĐỘ NGHE
============================================================ */
(() => {
  "use strict";

  // Đánh dấu chế độ standalone trên iOS/PWA để CSS phủ kín toàn màn hình.
  if (window.navigator.standalone === true || window.matchMedia?.("(display-mode: standalone)").matches) {
    document.documentElement.classList.add("is-standalone");
  }

  const PLAYLISTS = [
    {
      id: "P1",
      tabLabel: "Phần 1",
      title: "PNTT · Phần 1",
      url: "playlists/playlist_P1.json"
    },
    {
      id: "P2",
      tabLabel: "Phần 2",
      title: "PNTT · Phần 2",
      url: "playlists/playlist_P2.json"
    },
    {
      id: "KL",
      tabLabel: "Kiếm Lai",
      title: "Kiếm Lai",
      url: "playlists/playlist_KL.json"
    }
  ];

  const PLAYLIST_MAP = new Map(PLAYLISTS.map(p => [p.id, p]));
  const DEFAULT_PART = PLAYLISTS[0].id;
  const DEFAULT_RATE = 1.25;
  const RATES = [0.8, 1.0, 1.25, 1.5, 1.75, 2.0];
  const TIMER_OPTIONS = [
    { id: "off", label: "Tắt", isRed: true },
    { id: "15", label: "15p" },
    { id: "30", label: "30p" },
    { id: "45", label: "45p" },
    { id: "60", label: "60p" },
    { id: "end", label: "Hết tập" }
  ];

  const STORAGE_KEY = "pntt-player-state";
  const STORAGE_VERSION = 2;
  const SAVE_INTERVAL_MS = 5000;
  const MAX_PROGRESS_ENTRIES = 1500;
  const COMPLETE_RATIO = 0.98;
  const COMPLETE_REMAINING_SEC = 5;
  const BACKGROUND_MANIFEST_URL = "background/manifest.json";
  const DEFAULT_BACKGROUNDS = ["background/tn.jpg"];

  /* ============================================================
     DOM CACHE
  ============================================================ */
  const $ = (selector) => document.querySelector(selector);

  const dom = {
    container: $("#playerContainer"),
    audio: $("#audioPlayer"),
    bgBackdropImg: $("#bgBackdropImg"),
    navChannelBtn: $("#navChannelBtn"),
    navChannelTitle: $("#navChannelTitle"),
    trackTitle: $("#trackTitle"),
    trackAuthor: $("#trackAuthor"),
    autoNextToggle: $("#autoNextToggle"),
    progressBar: $("#progressBar"),
    progressFill: $("#progressFill"),
    progressThumbTrack: $("#progressThumbTrack"),
    progressThumb: $("#progressThumb"),
    seekTooltip: $("#seekTooltip"),
    curTimeLabel: $("#curTimeLabel"),
    remTimeLabel: $("#remTimeLabel"),
    prevEpBtn: $("#prevEpBtn"),
    rewind15Btn: $("#rewind15Btn"),
    playPauseBtn: $("#playPauseBtn"),
    playIcon: $("#playIcon"),
    pauseIcon: $("#pauseIcon"),
    loadingSpinner: $("#loadingSpinner"),
    forward15Btn: $("#forward15Btn"),
    nextEpBtn: $("#nextEpBtn"),
    openSpeedModalBtn: $("#openSpeedModalBtn"),
    speedLabel: $("#speedLabel"),
    timerInlineBadge: $("#timerInlineBadge"),
    drawerOpenBtn: $("#drawerOpenBtn"),
    dockBackdrop: $("#dockBackdrop"),
    pillOptionsBar: $("#pillOptionsBar"),
    dockTabSpeed: $("#dockTabSpeed"),
    dockSpeedText: $("#dockSpeedText"),
    dockTabTimer: $("#dockTabTimer"),
    dockTimerText: $("#dockTimerText"),
    dockCloseBtn: $("#dockCloseBtn"),
    bottomSheet: $("#bottomSheet"),
    sheetScrim: $("#sheetScrim"),
    sheetTabs: $("#sheetTabs"),
    sheetProgressText: $("#sheetProgressText"),
    sheetProgressPercent: $("#sheetProgressPercent"),
    sheetProgressFill: $("#sheetProgressFill"),
    sheetSearchInput: $("#sheetSearchInput"),
    searchClearBtn: $("#searchClearBtn"),
    scrollToActiveBtn: $("#scrollToActiveBtn"),
    epListContainer: $("#epListContainer"),
    playerStatus: $("#playerStatus")
  };

  /* ============================================================
     STATE & STORAGE (CÓ MIGRATION & CHỐNG GHI TRÙNG)
  ============================================================ */
  const state = {
    part: DEFAULT_PART,
    playlists: new Map(),      // part -> Episode[]
    episodeIndex: new Map(),   // part -> Map<id, index>
    loadingPromises: new Map(),
    current: null,
    autoNext: true,
    currentRate: DEFAULT_RATE,
    timerMode: null,
    timerEndAt: 0,
    timerTimeoutId: null,
    timerRefreshId: null,
    activeDockTab: "timer",
    playbackToken: 0,
    isLoadingAudio: false,
    isAudioReady: false,
    pendingSeek: 0,
    lastSaveAt: 0,
    lastSavedSignature: "",
    sheetOpen: false,
    sheetDirty: true,
    renderedPart: null,
    renderedQuery: null,
    renderedRows: new Map(),   // epId -> { row, info, badge, bar, barFill }
    activeRowId: null,
    history: {},               // part -> { id, time }
    progress: {},              // "part:id" -> { t, d, done?, u }
    backgrounds: [...DEFAULT_BACKGROUNDS],
    currentBackground: DEFAULT_BACKGROUNDS[0]
  };

  function progressKey(part, id) {
    return `${part}:${id}`;
  }

  function getEpisodeProgress(part, id) {
    return state.progress[progressKey(part, id)] || null;
  }

  function isProgressDone(entry) {
    if (!entry) return false;
    if (entry.done) return true;
    if (entry.d > 0 && (entry.t / entry.d >= COMPLETE_RATIO || entry.d - entry.t <= COMPLETE_REMAINING_SEC)) {
      return true;
    }
    return false;
  }

  function readSavedState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  }

  function hydrateProgressFromSaved(saved) {
    const progress = {};

    if (saved.progress && typeof saved.progress === "object") {
      for (const [key, val] of Object.entries(saved.progress)) {
        if (!val || typeof val !== "object") continue;
        const t = Number.isFinite(val.t) ? Math.max(0, Math.floor(val.t)) : 0;
        const d = Number.isFinite(val.d) ? Math.max(0, Math.floor(val.d)) : 0;
        const done = val.done ? 1 : 0;
        const u = Number.isFinite(val.u) ? Math.floor(val.u) : 0;
        if (t > 0 || done) {
          const entry = { t, d, u };
          if (done) entry.done = 1;
          progress[key] = entry;
        }
      }
    }

    // Tương thích ngược từ dữ liệu v1 (chỉ có history & part/id/time).
    if (saved.history && typeof saved.history === "object") {
      const nowSec = Math.floor(Date.now() / 1000);
      for (const [part, info] of Object.entries(saved.history)) {
        if (!info || !Number.isFinite(Number(info.id))) continue;
        const key = progressKey(part, Number(info.id));
        const time = Math.max(0, Math.floor(Number(info.time) || 0));
        if (!progress[key] && time > 0) {
          progress[key] = { t: time, d: 0, u: nowSec };
        }
      }
    }

    if (saved.part && Number.isFinite(Number(saved.id))) {
      const key = progressKey(saved.part, Number(saved.id));
      const time = Math.max(0, Math.floor(Number(saved.time) || 0));
      if (!progress[key] && time > 0) {
        progress[key] = { t: time, d: 0, u: Math.floor(Date.now() / 1000) };
      }
    }

    state.progress = progress;
  }

  function pruneProgressMap(maxEntries = MAX_PROGRESS_ENTRIES) {
    const keys = Object.keys(state.progress);
    if (keys.length <= maxEntries) return;

    keys.sort((a, b) => (state.progress[b]?.u || 0) - (state.progress[a]?.u || 0));
    const pruned = {};
    for (let i = 0; i < maxEntries; i += 1) {
      pruned[keys[i]] = state.progress[keys[i]];
    }
    state.progress = pruned;
  }

  function updateEpisodeProgress(part, id, currentSec, durationSec, markDone = false) {
    const key = progressKey(part, id);
    const prev = state.progress[key];
    const t = Math.max(0, Math.floor(Number.isFinite(currentSec) ? currentSec : 0));
    const d = Number.isFinite(durationSec) && durationSec > 0
      ? Math.floor(durationSec)
      : (prev?.d || 0);

    const reachedEnd = markDone || (d > 0 && (t / d >= COMPLETE_RATIO || d - t <= COMPLETE_REMAINING_SEC));
    // Giữ trạng thái "Đã nghe" nếu người dùng mới bấm vào tập cũ (chưa nghe quá 5s).
    const keepPrevDone = Boolean(prev?.done) && t < 5;
    const done = reachedEnd || keepPrevDone ? 1 : 0;

    if (t === 0 && !done && !prev) {
      return null;
    }

    const finalTime = markDone && d > 0 ? d : t;
    const entry = {
      t: finalTime,
      d,
      u: Math.floor(Date.now() / 1000)
    };
    if (done) entry.done = 1;

    const prevDone = prev?.done ? 1 : 0;
    state.progress[key] = entry;

    if (state.sheetOpen && state.renderedPart === part) {
      updateSingleRowProgress(id, entry);
      if (prevDone !== done || (!prev && finalTime > 0)) {
        updateSheetProgressSummary();
      }
    }

    return entry;
  }

  let saveDebounceTimer = null;

  function scheduleSaveState(force = false, markDone = false) {
    if (force) {
      clearTimeout(saveDebounceTimer);
      saveDebounceTimer = null;
      saveState(true, markDone);
      return;
    }

    if (saveDebounceTimer !== null) return;
    saveDebounceTimer = setTimeout(() => {
      saveDebounceTimer = null;
      saveState(false, false);
    }, 1000);
  }

  function writeStoragePayload(payload) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
      return true;
    } catch {
      // Nếu đầy bộ nhớ (QuotaExceededError), cắt gọn lịch sử cũ và thử lại 1 lần.
      pruneProgressMap(400);
      payload.progress = state.progress;
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
        return true;
      } catch {
        return false;
      }
    }
  }

  function saveState(force = false, markDone = false) {
    if (!state.current) return;

    const now = Date.now();
    if (!force && now - state.lastSaveAt < SAVE_INTERVAL_MS) return;

    // Nếu audio chưa tải xong metadata, giữ nguyên pendingSeek để tránh ghi đè 0.
    const rawTime = state.isAudioReady
      ? (Number.isFinite(dom.audio.currentTime) ? dom.audio.currentTime : 0)
      : state.pendingSeek;
    const duration = state.isAudioReady && Number.isFinite(dom.audio.duration) && dom.audio.duration > 0
      ? Math.floor(dom.audio.duration)
      : (getEpisodeProgress(state.current.part, state.current.id)?.d || 0);
    const second = Math.max(0, Math.floor(rawTime));

    const entry = updateEpisodeProgress(state.current.part, state.current.id, second, duration, markDone);
    const doneFlag = entry?.done ? 1 : 0;
    const savedTime = markDone && duration > 0 ? duration : second;

    const signature = `${state.current.part}|${state.current.id}|${savedTime}|${duration}|${state.currentRate}|${state.autoNext ? 1 : 0}|${doneFlag}`;
    if (signature === state.lastSavedSignature) return;

    state.history[state.current.part] = {
      id: state.current.id,
      time: savedTime
    };

    pruneProgressMap(MAX_PROGRESS_ENTRIES);

    const ok = writeStoragePayload({
      v: STORAGE_VERSION,
      part: state.current.part,
      id: state.current.id,
      time: savedTime,
      rate: state.currentRate,
      autoNext: state.autoNext,
      history: state.history,
      progress: state.progress
    });

    if (ok) {
      state.lastSavedSignature = signature;
      state.lastSaveAt = now;
    }
  }

  /* ============================================================
     TIỆN ÍCH HIỂN THỊ & FORMAT
  ============================================================ */
  let statusTimer = null;

  function showStatus(message) {
    const el = dom.playerStatus;
    if (!el) return;

    clearTimeout(statusTimer);
    if (!message) {
      el.classList.remove("visible");
      return;
    }

    el.textContent = message;
    el.classList.add("visible");
    statusTimer = setTimeout(() => {
      el.classList.remove("visible");
    }, 3200);
  }

  function formatTime(sec) {
    if (!Number.isFinite(sec) || sec < 0) return "0:00";
    const total = Math.floor(sec);
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;

    if (h > 0) {
      return `${h}:${m < 10 ? "0" : ""}${m}:${s < 10 ? "0" : ""}${s}`;
    }
    return `${m}:${s < 10 ? "0" : ""}${s}`;
  }

  function setLoadingState(loading) {
    if (state.isLoadingAudio === loading) return;
    state.isLoadingAudio = loading;
    dom.loadingSpinner.classList.toggle("hidden", !loading);
    if (loading) {
      dom.playIcon.classList.add("hidden");
      dom.pauseIcon.classList.add("hidden");
    } else {
      const isPlaying = !dom.audio.paused;
      dom.playIcon.classList.toggle("hidden", isPlaying);
      dom.pauseIcon.classList.toggle("hidden", !isPlaying);
    }
  }

  function updatePlayingVisuals(isPlaying) {
    dom.container.classList.toggle("is-playing", isPlaying);
    if (!state.isLoadingAudio) {
      dom.playIcon.classList.toggle("hidden", isPlaying);
      dom.pauseIcon.classList.toggle("hidden", !isPlaying);
    }
  }

  function updateStepButtons() {
    if (!state.current) {
      dom.prevEpBtn.disabled = true;
      dom.nextEpBtn.disabled = true;
      return;
    }
    const list = state.playlists.get(state.current.part) || [];
    const idx = state.episodeIndex.get(state.current.part)?.get(state.current.id) ?? -1;
    dom.prevEpBtn.disabled = idx <= 0;
    dom.nextEpBtn.disabled = idx < 0 || idx >= list.length - 1;
  }

  function updateHeaderMeta(part) {
    const meta = PLAYLIST_MAP.get(part);
    if (!meta) return;
    dom.navChannelTitle.textContent = meta.title;
    document.title = `${meta.title} - Haron Audio`;
  }

  /* ============================================================
     ẢNH NỀN NGẪU NHIÊN FULL MÀN HÌNH (KHÔNG CHẶN KHỞI ĐỘNG)
  ============================================================ */
  function normalizeBgPath(file) {
    const trimmed = String(file || "").trim();
    if (!trimmed) return "";
    if (/^(https?:)?\/\//i.test(trimmed) || trimmed.startsWith("background/")) {
      return trimmed;
    }
    return `background/${trimmed.replace(/^\.?\//, "")}`;
  }

  async function loadBackgroundManifest() {
    try {
      const res = await fetch(BACKGROUND_MANIFEST_URL, { cache: "default" });
      if (!res.ok) return;
      const data = await res.json();
      if (!Array.isArray(data)) return;

      const list = data.map(normalizeBgPath).filter(Boolean);
      if (list.length) {
        state.backgrounds = list;
      }
    } catch {
      // Dùng danh sách mặc định nếu chưa có manifest hoặc chạy offline.
    }
  }

  function pickRandomBackground() {
    const pool = state.backgrounds.length ? state.backgrounds : DEFAULT_BACKGROUNDS;
    let nextSrc = pool[0];

    if (pool.length > 1) {
      const candidates = pool.filter(src => src !== state.currentBackground);
      const sourcePool = candidates.length ? candidates : pool;
      nextSrc = sourcePool[Math.floor(Math.random() * sourcePool.length)];
    }

    state.currentBackground = nextSrc;

    if (dom.bgBackdropImg && dom.bgBackdropImg.getAttribute("src") !== nextSrc) {
      dom.bgBackdropImg.style.opacity = "0.25";
      dom.bgBackdropImg.onload = () => {
        dom.bgBackdropImg.style.opacity = "1";
      };
      dom.bgBackdropImg.onerror = () => {
        dom.bgBackdropImg.style.opacity = "1";
      };
      dom.bgBackdropImg.src = nextSrc;
    }
  }

  /* ============================================================
     TẢI PLAYLIST (CÓ CACHE & CHỐNG GỌI TRÙNG)
  ============================================================ */
  function normalizeEpisode(item, index, part) {
    const id = Number(item.id ?? index + 1);
    const title = String(item.title ?? `Tập ${index + 1}`);
    const chapterStart = Number(item.chapter_start ?? 0);
    const chapterEnd = Number(item.chapter_end ?? chapterStart);

    return {
      id,
      title,
      src: String(item.src ?? ""),
      part: String(item.part ?? part),
      chapter_start: chapterStart,
      chapter_end: chapterEnd,
      _searchKey: `${title} ${id} ${chapterStart} ${chapterEnd}`.toLocaleLowerCase("vi")
    };
  }

  async function loadPart(part) {
    if (state.playlists.has(part)) {
      return state.playlists.get(part);
    }

    if (state.loadingPromises.has(part)) {
      return state.loadingPromises.get(part);
    }

    const meta = PLAYLIST_MAP.get(part);
    if (!meta) {
      throw new Error(`Playlist không tồn tại: ${part}`);
    }

    const promise = (async () => {
      try {
        const res = await fetch(meta.url, { cache: "force-cache" });
        if (!res.ok) {
          throw new Error(`Không tải được ${meta.title} (HTTP ${res.status}).`);
        }

        const data = await res.json();
        if (!Array.isArray(data)) {
          throw new Error(`Playlist ${meta.title} không đúng định dạng mảng JSON.`);
        }

        const list = data
          .map((item, i) => normalizeEpisode(item, i, part))
          .filter(item => item.src);

        const idxMap = new Map();
        for (let i = 0; i < list.length; i += 1) {
          idxMap.set(list[i].id, i);
        }

        state.playlists.set(part, list);
        state.episodeIndex.set(part, idxMap);
        return list;
      } catch (error) {
        showStatus(error?.message || "Không tải được danh sách tập. Kiểm tra kết nối mạng.");
        throw error;
      } finally {
        state.loadingPromises.delete(part);
      }
    })();

    state.loadingPromises.set(part, promise);
    return promise;
  }

  /* ============================================================
     PHÁT AUDIO
  ============================================================ */
  let activeMetadataHandler = null;

  async function playEpisode(ep, seekTo = 0, autoPlay = true) {
    if (!ep || !ep.src) {
      showStatus("Tập này chưa có đường dẫn audio hợp lệ.");
      return;
    }

    // Lưu tiến độ tập trước trước khi chuyển.
    scheduleSaveState(true);

    const token = ++state.playbackToken;
    const prevPart = state.current?.part;
    const isSwitchingEpisode = state.current && (state.current.id !== ep.id || state.current.part !== ep.part);

    if (activeMetadataHandler) {
      dom.audio.removeEventListener("loadedmetadata", activeMetadataHandler);
      activeMetadataHandler = null;
    }

    const targetSeek = Math.max(0, Math.floor(Number(seekTo) || 0));
    state.current = ep;
    state.part = ep.part;
    state.isAudioReady = false;
    state.pendingSeek = targetSeek;

    if (isSwitchingEpisode) {
      pickRandomBackground();
    }

    showStatus("");
    updateHeaderMeta(ep.part);
    dom.trackTitle.textContent = ep.title;
    dom.trackAuthor.textContent = `Haron Audio · Chương ${ep.chapter_start}–${ep.chapter_end}`;

    updateMediaSessionMetadata(ep);
    updateStepButtons();

    // Hiển thị trước tiến độ đã lưu nếu có duration cached để tránh giật về 0:00.
    const cachedProg = getEpisodeProgress(ep.part, ep.id);
    if (targetSeek > 0 && cachedProg?.d > 0) {
      updateProgressUI(Math.min(targetSeek, cachedProg.d), cachedProg.d, true);
    } else {
      updateProgressUI(0, 0, true);
    }

    dom.audio.pause();
    dom.audio.playbackRate = state.currentRate;
    dom.audio.preload = "metadata";
    dom.audio.src = ep.src;

    if (autoPlay) {
      setLoadingState(true);
    }

    activeMetadataHandler = async () => {
      if (token !== state.playbackToken) return;

      dom.audio.playbackRate = state.currentRate;

      const duration = Number.isFinite(dom.audio.duration) && dom.audio.duration > 0
        ? dom.audio.duration
        : 0;

      if (targetSeek > 0 && duration > 0) {
        const safeSeek = Math.min(targetSeek, Math.max(0, duration - 1));
        try {
          dom.audio.currentTime = safeSeek;
        } catch {
          // Bỏ qua nếu trình duyệt chưa cho seek.
        }
        updateProgressUI(safeSeek, duration, true);
      } else {
        updateProgressUI(dom.audio.currentTime || 0, duration, true);
      }

      state.isAudioReady = true;
      state.pendingSeek = 0;

      if (autoPlay) {
        try {
          await dom.audio.play();
          showStatus("");
        } catch (error) {
          setLoadingState(false);
          if (token === state.playbackToken && error?.name !== "AbortError") {
            showStatus("Chạm nút phát để bắt đầu nghe.");
          }
        }
      } else {
        setLoadingState(false);
      }

      syncMediaPositionState();
      scheduleSaveState(true);
    };

    dom.audio.addEventListener("loadedmetadata", activeMetadataHandler, { once: true });
    dom.audio.load();

    // Cập nhật danh sách tập ở chế độ O(1) nếu đang mở và hiển thị cùng phần.
    if (state.sheetOpen) {
      if (state.renderedPart === ep.part && prevPart === ep.part) {
        updateActiveEpisodeRow();
      } else if (state.renderedPart === ep.part) {
        renderEpisodeList(true);
      }
    } else {
      state.sheetDirty = true;
    }
  }

  function togglePlay() {
    if (!state.current) {
      const curList = state.playlists.get(state.part);
      if (curList?.length) {
        playEpisode(curList[0], 0, true);
      }
      return;
    }

    if (dom.audio.paused) {
      dom.audio.playbackRate = state.currentRate;
      dom.audio.play().catch(() => {
        setLoadingState(false);
        showStatus("Không thể phát lúc này. Hãy chạm Play để thử lại.");
      });
    } else {
      dom.audio.pause();
    }
  }

  function stepEpisode(delta) {
    if (!state.current) return;
    const part = state.current.part;
    const list = state.playlists.get(part) || [];
    const idx = state.episodeIndex.get(part)?.get(state.current.id) ?? -1;
    const target = list[idx + delta];
    if (target) {
      const prog = getEpisodeProgress(target.part, target.id);
      const resumeSec = prog && !isProgressDone(prog) ? prog.t : 0;
      playEpisode(target, resumeSec, true);
    }
  }

  /* ============================================================
     SỰ KIỆN AUDIO
  ============================================================ */
  dom.audio.addEventListener("waiting", () => {
    if (state.current && !dom.audio.paused) {
      setLoadingState(true);
    }
  });

  dom.audio.addEventListener("canplay", () => {
    setLoadingState(false);
  });

  dom.audio.addEventListener("playing", () => {
    setLoadingState(false);
    dom.audio.playbackRate = state.currentRate;
    updatePlayingVisuals(true);
    syncMediaPositionState();
  });

  dom.audio.addEventListener("play", () => {
    updatePlayingVisuals(true);
  });

  dom.audio.addEventListener("pause", () => {
    setLoadingState(false);
    updatePlayingVisuals(false);
    scheduleSaveState(true);
  });

  dom.audio.addEventListener("error", () => {
    setLoadingState(false);
    if (!state.current) return;
    showStatus("Không tải được audio. Kiểm tra mạng hoặc thử lại sau.");
    scheduleSaveState(true);
  });

  dom.audio.addEventListener("ended", () => {
    scheduleSaveState(true, true);

    if (state.timerMode === "end") {
      clearTimer();
      return;
    }

    if (state.autoNext) {
      stepEpisode(1);
    }
  });

  /* ============================================================
     THANH TIẾN TRÌNH & TUA AUDIO (GPU-ONLY + CACHE DOM)
  ============================================================ */
  let isDraggingSeek = false;
  let seekTargetRatio = 0;
  let seekRafId = null;
  let cachedSeekRect = null;
  let lastUiCurSec = -1;
  let lastUiRemSec = -1;
  let lastUiAriaPct = -1;
  let lastSheetProgressSec = -1;

  function updateProgressUI(currentSec, totalSec, forceText = false) {
    const valid = Number.isFinite(totalSec) && totalSec > 0;
    const ratio = valid ? Math.min(1, Math.max(0, currentSec / totalSec)) : 0;
    const percent = ratio * 100;

    dom.progressFill.style.transform = `scaleX(${ratio})`;
    dom.progressThumbTrack.style.transform = `translate3d(${percent}%, 0, 0)`;

    const roundedPct = Math.round(percent);
    if (forceText || roundedPct !== lastUiAriaPct) {
      lastUiAriaPct = roundedPct;
      dom.progressBar.setAttribute("aria-valuenow", String(roundedPct));
    }

    if (valid) {
      const curFloor = Math.floor(currentSec);
      const remFloor = Math.floor(Math.max(0, totalSec - currentSec));

      if (forceText || curFloor !== lastUiCurSec) {
        lastUiCurSec = curFloor;
        dom.curTimeLabel.textContent = formatTime(curFloor);
      }
      if (forceText || remFloor !== lastUiRemSec) {
        lastUiRemSec = remFloor;
        dom.remTimeLabel.textContent = `-${formatTime(remFloor)}`;
      }
      if (isDraggingSeek) {
        dom.seekTooltip.textContent = formatTime(currentSec);
        dom.seekTooltip.style.left = `${percent}%`;
      }
    } else if (forceText || lastUiCurSec !== -2) {
      lastUiCurSec = -2;
      lastUiRemSec = -2;
      dom.curTimeLabel.textContent = "0:00";
      dom.remTimeLabel.textContent = "-0:00";
    }
  }

  dom.audio.addEventListener("timeupdate", () => {
    if (isDraggingSeek) return;

    // Khi tab/màn hình ẩn: vẫn lên lịch lưu tiến độ nhưng bỏ qua cập nhật DOM.
    if (document.hidden) {
      scheduleSaveState(false);
      return;
    }

    const cur = dom.audio.currentTime || 0;
    const dur = dom.audio.duration;
    updateProgressUI(cur, dur);

    // Cập nhật tiến độ trực tiếp trên dòng đang phát nếu danh sách tập đang mở (tối đa 1 lần/giây).
    const curSec = Math.floor(cur);
    if (state.sheetOpen && state.current && state.renderedPart === state.current.part && curSec !== lastSheetProgressSec) {
      lastSheetProgressSec = curSec;
      const liveEntry = updateEpisodeProgress(state.current.part, state.current.id, curSec, dur, false);
      if (liveEntry) {
        updateSingleRowProgress(state.current.id, liveEntry);
      }
    }

    scheduleSaveState(false);
  });

  dom.audio.addEventListener("durationchange", () => {
    if (!document.hidden) {
      updateProgressUI(dom.audio.currentTime || 0, dom.audio.duration, true);
    }
    syncMediaPositionState();
  });

  function applySeek(targetSec) {
    if (!Number.isFinite(dom.audio.duration) || dom.audio.duration <= 0) return;

    const clamped = Math.max(0, Math.min(dom.audio.duration, targetSec));
    try {
      dom.audio.currentTime = clamped;
    } catch {
      // Bỏ qua nếu trình duyệt chưa sẵn sàng seek.
    }

    updateProgressUI(clamped, dom.audio.duration, true);
    syncMediaPositionState();
    scheduleSaveState(true);
  }

  function getRatioFromPointer(e) {
    const rect = cachedSeekRect || dom.progressBar.getBoundingClientRect();
    if (!rect.width) return 0;
    return Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
  }

  function scheduleDragRender() {
    if (seekRafId !== null) return;
    seekRafId = requestAnimationFrame(() => {
      seekRafId = null;
      if (Number.isFinite(dom.audio.duration) && dom.audio.duration > 0) {
        updateProgressUI(seekTargetRatio * dom.audio.duration, dom.audio.duration);
      }
    });
  }

  dom.progressBar.addEventListener("pointerdown", (e) => {
    if (!Number.isFinite(dom.audio.duration) || dom.audio.duration <= 0) return;
    isDraggingSeek = true;
    cachedSeekRect = dom.progressBar.getBoundingClientRect();
    dom.progressBar.classList.add("dragging");
    dom.progressBar.setPointerCapture(e.pointerId);
    seekTargetRatio = getRatioFromPointer(e);
    updateProgressUI(seekTargetRatio * dom.audio.duration, dom.audio.duration, true);
  });

  dom.progressBar.addEventListener("pointermove", (e) => {
    if (!isDraggingSeek) return;
    seekTargetRatio = getRatioFromPointer(e);
    scheduleDragRender();
  });

  function finishSeekDrag(e) {
    if (!isDraggingSeek) return;
    isDraggingSeek = false;
    cachedSeekRect = null;
    dom.progressBar.classList.remove("dragging");
    if (dom.progressBar.hasPointerCapture(e.pointerId)) {
      dom.progressBar.releasePointerCapture(e.pointerId);
    }
    if (seekRafId !== null) {
      cancelAnimationFrame(seekRafId);
      seekRafId = null;
    }
    if (Number.isFinite(dom.audio.duration) && dom.audio.duration > 0) {
      applySeek(seekTargetRatio * dom.audio.duration);
    }
  }

  dom.progressBar.addEventListener("pointerup", finishSeekDrag);
  dom.progressBar.addEventListener("pointercancel", finishSeekDrag);

  dom.progressBar.addEventListener("keydown", (e) => {
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      applySeek((dom.audio.currentTime || 0) - 15);
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      applySeek((dom.audio.currentTime || 0) + 15);
    }
  });

  /* ============================================================
     ĐIỀU KHIỂN PHÁT & CÁC NÚT CHÍNH
  ============================================================ */
  dom.rewind15Btn.addEventListener("click", () => applySeek((dom.audio.currentTime || 0) - 15));
  dom.forward15Btn.addEventListener("click", () => applySeek((dom.audio.currentTime || 0) + 15));
  dom.prevEpBtn.addEventListener("click", () => stepEpisode(-1));
  dom.nextEpBtn.addEventListener("click", () => stepEpisode(1));
  dom.playPauseBtn.addEventListener("click", togglePlay);

  dom.autoNextToggle.addEventListener("change", (e) => {
    state.autoNext = e.target.checked;
    scheduleSaveState(true);
  });

  /* ============================================================
     DOCK: TỐC ĐỘ PHÁT & HẸN GIỜ TẮT (ÍT WAKEUP, CHỐNG TRÔI GIỜ)
  ============================================================ */
  function openDock(tab = "speed") {
    state.activeDockTab = tab;
    renderDock();
    dom.dockBackdrop.classList.add("open");
    dom.dockBackdrop.setAttribute("aria-hidden", "false");
  }

  function closeDock() {
    dom.dockBackdrop.classList.remove("open");
    dom.dockBackdrop.setAttribute("aria-hidden", "true");
  }

  function renderDock() {
    const isTimer = state.activeDockTab === "timer";
    dom.dockTabTimer.classList.toggle("active", isTimer);
    dom.dockTabSpeed.classList.toggle("active", !isTimer);

    const fragment = document.createDocumentFragment();

    if (isTimer) {
      for (const opt of TIMER_OPTIONS) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = `pill-opt${opt.isRed ? " red" : ""}`;
        btn.dataset.timerId = opt.id;

        const isActive = (opt.id === "off" && !state.timerMode) || state.timerMode === opt.id;
        if (isActive) btn.classList.add("active");

        btn.textContent = opt.label;
        fragment.appendChild(btn);
      }
    } else {
      for (const rate of RATES) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "pill-opt";
        btn.dataset.rate = String(rate);
        if (state.currentRate === rate) btn.classList.add("active");
        btn.textContent = `${rate}x`;
        fragment.appendChild(btn);
      }
    }

    dom.pillOptionsBar.replaceChildren(fragment);
  }

  dom.pillOptionsBar.addEventListener("click", (e) => {
    const btn = e.target.closest(".pill-opt");
    if (!btn) return;

    if (btn.dataset.timerId) {
      const id = btn.dataset.timerId;
      if (id === "off") clearTimer();
      else if (id === "end") setTimerEndEpisode();
      else setTimerMinutes(parseInt(id, 10));
      renderDock();
    } else if (btn.dataset.rate) {
      setSpeed(Number(btn.dataset.rate));
      renderDock();
    }
  });

  let lastTimerLabel = "";

  function updateTimerUI(label) {
    if (label === lastTimerLabel) return;
    lastTimerLabel = label;

    if (label) {
      dom.timerInlineBadge.textContent = label;
      dom.timerInlineBadge.classList.remove("hidden");
      dom.dockTimerText.textContent = label;
    } else {
      dom.timerInlineBadge.textContent = "";
      dom.timerInlineBadge.classList.add("hidden");
      dom.dockTimerText.textContent = "Hẹn giờ";
    }
  }

  function setSpeed(rate) {
    const validRate = RATES.includes(rate) ? rate : DEFAULT_RATE;
    state.currentRate = validRate;
    dom.audio.playbackRate = validRate;

    const label = `${validRate}x`;
    dom.speedLabel.textContent = label;
    dom.dockSpeedText.textContent = label;
    dom.openSpeedModalBtn.classList.toggle("is-active", validRate !== 1 || Boolean(state.timerMode));

    syncMediaPositionState();
    scheduleSaveState(true);
  }

  function clearTimer() {
    clearTimeout(state.timerTimeoutId);
    clearInterval(state.timerRefreshId);
    state.timerMode = null;
    state.timerEndAt = 0;
    state.timerTimeoutId = null;
    state.timerRefreshId = null;
    updateTimerUI("");
    dom.openSpeedModalBtn.classList.toggle("is-active", state.currentRate !== 1);
  }

  function refreshCountdownTimer() {
    if (!state.timerEndAt) return;
    const remainingMs = state.timerEndAt - Date.now();
    if (remainingMs <= 0) {
      dom.audio.pause();
      clearTimer();
      showStatus("Đã hết thời gian hẹn giờ.");
      return;
    }
    const mins = Math.ceil(remainingMs / 60000);
    updateTimerUI(`${mins}p`);
  }

  function setTimerMinutes(min) {
    clearTimer();
    const durationMs = min * 60 * 1000;
    state.timerMode = String(min);
    state.timerEndAt = Date.now() + durationMs;
    updateTimerUI(`${min}p`);
    dom.openSpeedModalBtn.classList.add("is-active");

    state.timerTimeoutId = setTimeout(refreshCountdownTimer, durationMs);
    // Chỉ cập nhật nhãn mỗi 15 giây thay vì mỗi 1 giây để tiết kiệm CPU.
    state.timerRefreshId = setInterval(refreshCountdownTimer, 15000);
  }

  function setTimerEndEpisode() {
    clearTimer();
    state.timerMode = "end";
    updateTimerUI("Hết tập");
    dom.openSpeedModalBtn.classList.add("is-active");
  }

  dom.openSpeedModalBtn.addEventListener("click", () => openDock("speed"));
  dom.dockTabSpeed.addEventListener("click", () => {
    state.activeDockTab = "speed";
    renderDock();
  });
  dom.dockTabTimer.addEventListener("click", () => {
    state.activeDockTab = "timer";
    renderDock();
  });
  dom.dockCloseBtn.addEventListener("click", closeDock);
  dom.dockBackdrop.addEventListener("click", (e) => {
    if (e.target === dom.dockBackdrop) closeDock();
  });

  /* ============================================================
     DANH SÁCH TẬP, TIẾN ĐỘ TỪNG CHƯƠNG & CHUYỂN PLAYLIST
  ============================================================ */
  function renderPartTabs() {
    const fragment = document.createDocumentFragment();
    for (const pl of PLAYLISTS) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `part-tab-btn${state.part === pl.id ? " active" : ""}`;
      btn.dataset.part = pl.id;
      btn.setAttribute("role", "tab");
      btn.setAttribute("aria-selected", String(state.part === pl.id));
      btn.textContent = pl.tabLabel;
      fragment.appendChild(btn);
    }
    dom.sheetTabs.replaceChildren(fragment);
  }

  function updateActiveTabHighlight(part) {
    dom.sheetTabs.querySelectorAll(".part-tab-btn").forEach(btn => {
      const isActive = btn.dataset.part === part;
      btn.classList.toggle("active", isActive);
      btn.setAttribute("aria-selected", String(isActive));
    });
  }

  function createPlayingIndicator() {
    const marker = document.createElement("span");
    marker.className = "sheet-ep-playing";
    marker.setAttribute("aria-label", "Đang phát");
    for (let i = 0; i < 3; i += 1) {
      const bar = document.createElement("span");
      bar.className = "eq-bar";
      marker.appendChild(bar);
    }
    return marker;
  }

  function formatProgressBadgeText(entry) {
    if (!entry) return "";
    if (isProgressDone(entry)) return "✓ Đã nghe";
    if (entry.t <= 0) return "";
    if (entry.d > 0) {
      const pct = Math.min(99, Math.max(1, Math.round((entry.t / entry.d) * 100)));
      return `${formatTime(entry.t)} / ${formatTime(entry.d)} (${pct}%)`;
    }
    return `Đã nghe ${formatTime(entry.t)}`;
  }

  function applyRowProgress(refs, entry) {
    if (!refs) return;
    const done = isProgressDone(entry);
    const hasProgress = Boolean(entry && (done || entry.t > 0));

    refs.row.classList.toggle("is-completed", done);

    if (!hasProgress) {
      if (refs.badge) {
        refs.badge.textContent = "";
        refs.badge.classList.remove("is-done");
      }
      if (refs.bar) {
        refs.bar.remove();
        refs.bar = null;
        refs.barFill = null;
      }
      return;
    }

    refs.badge.textContent = formatProgressBadgeText(entry);
    refs.badge.classList.toggle("is-done", done);

    const ratio = done
      ? 1
      : (entry.d > 0 ? Math.min(1, Math.max(0.02, entry.t / entry.d)) : 0.08);

    if (!refs.bar) {
      const bar = document.createElement("span");
      bar.className = "sheet-ep-bar";
      bar.setAttribute("aria-hidden", "true");

      const fill = document.createElement("span");
      fill.className = "sheet-ep-bar-fill";
      bar.appendChild(fill);

      refs.info.appendChild(bar);
      refs.bar = bar;
      refs.barFill = fill;
    }

    refs.barFill.classList.toggle("is-done", done);
    refs.barFill.style.transform = `scaleX(${ratio})`;
  }

  function updateSingleRowProgress(epId, entry) {
    const refs = state.renderedRows.get(epId);
    if (refs) {
      applyRowProgress(refs, entry);
    }
  }

  function updateSheetProgressSummary() {
    const list = state.playlists.get(state.part) || [];
    const total = list.length;

    if (!total) {
      dom.sheetProgressText.textContent = "Tiến độ: 0 / 0 tập";
      dom.sheetProgressPercent.textContent = "0%";
      dom.sheetProgressFill.style.transform = "scaleX(0)";
      return;
    }

    let completed = 0;
    let inProgress = 0;

    for (let i = 0; i < total; i += 1) {
      const entry = getEpisodeProgress(state.part, list[i].id);
      if (!entry) continue;
      if (isProgressDone(entry)) {
        completed += 1;
      } else if (entry.t > 0) {
        inProgress += 1;
      }
    }

    const ratio = completed / total;
    const pct = Math.round(ratio * 100);
    const inProgSuffix = inProgress > 0 ? ` · ${inProgress} đang nghe` : "";

    dom.sheetProgressText.textContent = `Đã nghe ${completed} / ${total} tập${inProgSuffix}`;
    dom.sheetProgressPercent.textContent = `${pct}%`;
    dom.sheetProgressFill.style.transform = `scaleX(${ratio})`;
  }

  function updateActiveEpisodeRow() {
    if (state.activeRowId !== null) {
      const prevRefs = state.renderedRows.get(state.activeRowId);
      if (prevRefs) {
        prevRefs.row.classList.remove("active");
        prevRefs.row.setAttribute("aria-current", "false");
        prevRefs.row.querySelector(".sheet-ep-playing")?.remove();
      }
      state.activeRowId = null;
    }

    if (!state.current || state.current.part !== state.part) return;

    const nextRefs = state.renderedRows.get(state.current.id);
    if (nextRefs) {
      nextRefs.row.classList.add("active");
      nextRefs.row.setAttribute("aria-current", "true");
      nextRefs.row.appendChild(createPlayingIndicator());
      state.activeRowId = state.current.id;
    }
  }

  function renderEpisodeList(force = false) {
    const query = dom.sheetSearchInput.value.trim().toLocaleLowerCase("vi");

    if (!force && !state.sheetDirty && state.renderedPart === state.part && state.renderedQuery === query) {
      updateSheetProgressSummary();
      return;
    }

    state.renderedPart = state.part;
    state.renderedQuery = query;
    state.sheetDirty = false;
    state.renderedRows.clear();
    state.activeRowId = null;

    updateSheetProgressSummary();

    const fullList = state.playlists.get(state.part) || [];
    const list = query
      ? fullList.filter(item => item._searchKey.includes(query))
      : fullList;

    if (!list.length) {
      const empty = document.createElement("div");
      empty.className = "sheet-empty";
      empty.textContent = fullList.length
        ? "Không tìm thấy tập phù hợp."
        : "Đang tải danh sách tập...";
      dom.epListContainer.replaceChildren(empty);
      return;
    }

    const fragment = document.createDocumentFragment();
    const curId = state.current?.part === state.part ? state.current.id : null;

    for (let i = 0; i < list.length; i += 1) {
      const ep = list[i];
      const isCur = curId === ep.id;
      const entry = getEpisodeProgress(ep.part, ep.id);

      const row = document.createElement("button");
      row.type = "button";
      row.className = `sheet-ep-item${isCur ? " active" : ""}`;
      row.dataset.id = String(ep.id);
      row.setAttribute("aria-current", isCur ? "true" : "false");

      const info = document.createElement("span");
      info.className = "sheet-ep-info";

      const title = document.createElement("span");
      title.className = "sheet-ep-title";
      title.textContent = ep.title;

      const subRow = document.createElement("span");
      subRow.className = "sheet-ep-sub-row";

      const sub = document.createElement("span");
      sub.className = "sheet-ep-sub";
      sub.textContent = `Chương ${ep.chapter_start} – ${ep.chapter_end}`;

      const badge = document.createElement("span");
      badge.className = "sheet-ep-progress-badge";

      subRow.append(sub, badge);
      info.append(title, subRow);
      row.appendChild(info);

      const refs = { row, info, badge, bar: null, barFill: null };
      if (entry) {
        applyRowProgress(refs, entry);
      }

      if (isCur) {
        row.appendChild(createPlayingIndicator());
        state.activeRowId = ep.id;
      }

      state.renderedRows.set(ep.id, refs);
      fragment.appendChild(row);
    }

    dom.epListContainer.replaceChildren(fragment);
  }

  async function switchPart(part) {
    if (!PLAYLIST_MAP.has(part)) return;

    state.part = part;
    state.sheetDirty = true;
    updateActiveTabHighlight(part);

    try {
      await loadPart(part);
      showStatus("");
    } catch {
      if (state.sheetOpen) renderEpisodeList(true);
      return;
    }

    // Chỉ render danh sách DOM khi Bottom Sheet đang mở để tiết kiệm RAM/CPU.
    if (state.sheetOpen) {
      renderEpisodeList(true);
      scrollToActiveEpisode(false);
    }
  }

  function scrollToActiveEpisode(smooth = true) {
    const activeRefs = state.activeRowId !== null ? state.renderedRows.get(state.activeRowId) : null;
    if (activeRefs) {
      activeRefs.row.scrollIntoView({
        block: "center",
        behavior: smooth ? "smooth" : "auto"
      });
    }
  }

  function openSheet() {
    state.sheetOpen = true;
    // Đồng bộ tiến độ tập hiện tại trước khi hiển thị danh sách.
    if (state.current && state.isAudioReady) {
      updateEpisodeProgress(
        state.current.part,
        state.current.id,
        dom.audio.currentTime || 0,
        dom.audio.duration,
        false
      );
    }
    renderEpisodeList();
    dom.bottomSheet.classList.add("open");
    dom.bottomSheet.setAttribute("aria-hidden", "false");
    requestAnimationFrame(() => scrollToActiveEpisode(false));
  }

  function closeSheet() {
    state.sheetOpen = false;
    dom.bottomSheet.classList.remove("open");
    dom.bottomSheet.setAttribute("aria-hidden", "true");
  }

  dom.epListContainer.addEventListener("click", (event) => {
    const row = event.target.closest(".sheet-ep-item");
    if (!row || !dom.epListContainer.contains(row)) return;

    const list = state.playlists.get(state.part) || [];
    const idx = state.episodeIndex.get(state.part)?.get(Number(row.dataset.id));
    const ep = idx !== undefined ? list[idx] : null;

    if (ep) {
      const prog = getEpisodeProgress(ep.part, ep.id);
      let resumeSec = 0;
      if (prog && !isProgressDone(prog) && prog.t > 0) {
        resumeSec = prog.t;
      } else if (!prog) {
        const savedPartHistory = state.history[ep.part];
        if (savedPartHistory && savedPartHistory.id === ep.id) {
          resumeSec = Number(savedPartHistory.time || 0);
        }
      }
      playEpisode(ep, resumeSec, true);
      closeSheet();
    }
  });

  dom.sheetTabs.addEventListener("click", (e) => {
    const btn = e.target.closest(".part-tab-btn");
    if (!btn || !btn.dataset.part) return;
    switchPart(btn.dataset.part);
  });

  let searchDebounceTimer = null;
  dom.sheetSearchInput.addEventListener("input", () => {
    dom.searchClearBtn.classList.toggle("hidden", !dom.sheetSearchInput.value);
    clearTimeout(searchDebounceTimer);
    searchDebounceTimer = setTimeout(() => renderEpisodeList(), 150);
  });

  dom.searchClearBtn.addEventListener("click", () => {
    dom.sheetSearchInput.value = "";
    dom.searchClearBtn.classList.add("hidden");
    renderEpisodeList();
    dom.sheetSearchInput.focus();
  });

  dom.scrollToActiveBtn.addEventListener("click", () => scrollToActiveEpisode(true));
  dom.drawerOpenBtn.addEventListener("click", openSheet);
  dom.navChannelBtn.addEventListener("click", openSheet);
  dom.sheetScrim.addEventListener("click", closeSheet);

  /* ============================================================
     MEDIA SESSION & PHÍM TẮT
  ============================================================ */
  function updateMediaSessionMetadata(ep) {
    if (!("mediaSession" in navigator) || !("MediaMetadata" in window)) return;
    const meta = PLAYLIST_MAP.get(ep.part);
    navigator.mediaSession.metadata = new MediaMetadata({
      title: ep.title,
      artist: "Haron Audio",
      album: meta ? meta.title : ep.part
    });
  }

  function syncMediaPositionState() {
    if (!("mediaSession" in navigator) || !navigator.mediaSession.setPositionState) return;
    const duration = dom.audio.duration;
    if (!Number.isFinite(duration) || duration <= 0) return;

    try {
      navigator.mediaSession.setPositionState({
        duration,
        playbackRate: state.currentRate,
        position: Math.min(duration, Math.max(0, dom.audio.currentTime || 0))
      });
    } catch {
      // Bỏ qua nếu trình duyệt không hỗ trợ.
    }
  }

  if ("mediaSession" in navigator && navigator.mediaSession.setActionHandler) {
    try {
      navigator.mediaSession.setActionHandler("play", () => dom.audio.play().catch(() => {}));
      navigator.mediaSession.setActionHandler("pause", () => dom.audio.pause());
      navigator.mediaSession.setActionHandler("previoustrack", () => stepEpisode(-1));
      navigator.mediaSession.setActionHandler("nexttrack", () => stepEpisode(1));
      navigator.mediaSession.setActionHandler("seekbackward", (details) => {
        applySeek((dom.audio.currentTime || 0) - (details.seekOffset || 15));
      });
      navigator.mediaSession.setActionHandler("seekforward", (details) => {
        applySeek((dom.audio.currentTime || 0) + (details.seekOffset || 15));
      });
    } catch {
      // Một số action có thể không được hỗ trợ trên thiết bị cụ thể.
    }
  }

  document.addEventListener("keydown", (e) => {
    const tag = e.target?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA") {
      if (e.key === "Escape") {
        e.target.blur();
        closeSheet();
      }
      return;
    }

    if (e.key === "Escape") {
      closeDock();
      closeSheet();
      return;
    }

    if (e.code === "Space") {
      e.preventDefault();
      togglePlay();
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      applySeek((dom.audio.currentTime || 0) - 15);
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      applySeek((dom.audio.currentTime || 0) + 15);
    }
  });

  /* ============================================================
     LƯU TRẠNG THÁI & ĐỒNG BỘ KHI CHUYỂN TAB / RỜI TRANG
  ============================================================ */
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      scheduleSaveState(true);
    } else {
      if (state.current && state.isAudioReady) {
        updateProgressUI(dom.audio.currentTime || 0, dom.audio.duration, true);
      }
      if (state.timerEndAt) {
        refreshCountdownTimer();
      }
    }
  });
  window.addEventListener("pagehide", () => scheduleSaveState(true));
  window.addEventListener("beforeunload", () => scheduleSaveState(true));

  /* ============================================================
     KHỞI TẠO TRÌNH PHÁT (SONG SONG, KHÔNG CHẶN)
  ============================================================ */
  (async function init() {
    const saved = readSavedState();
    const initPart = PLAYLIST_MAP.has(saved.part) ? saved.part : DEFAULT_PART;

    if (saved.history && typeof saved.history === "object") {
      state.history = saved.history;
    }
    hydrateProgressFromSaved(saved);

    if (typeof saved.autoNext === "boolean") {
      state.autoNext = saved.autoNext;
      dom.autoNextToggle.checked = saved.autoNext;
    }

    setSpeed(saved.rate ? Number(saved.rate) : DEFAULT_RATE);
    renderPartTabs();
    updateHeaderMeta(initPart);
    updateStepButtons();

    // Tải manifest ảnh nền song song, không chặn việc tải playlist & audio.
    loadBackgroundManifest().then(() => {
      if (state.backgrounds.length > 1) {
        pickRandomBackground();
      }
    });

    try {
      await switchPart(initPart);
    } catch {
      showStatus("Không tải được playlist. Kiểm tra kết nối hoặc tệp JSON.");
      return;
    }

    const list = state.playlists.get(initPart) || [];
    const targetId = saved.id ?? state.history[initPart]?.id;
    const target = (targetId && list.find(x => x.id === Number(targetId))) || list[0];

    if (target) {
      const prog = getEpisodeProgress(initPart, target.id);
      const resumeTime = prog && !isProgressDone(prog)
        ? prog.t
        : Number(saved.time ?? state.history[initPart]?.time ?? 0);
      await playEpisode(target, resumeTime, false);
    }
  })();
})();
