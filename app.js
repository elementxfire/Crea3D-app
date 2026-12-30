(() => {
  "use strict";

  const API_URL =
    "https://script.google.com/macros/s/AKfycbwZPw8mBRlTYUOD8ipa_pZzssYPitmNPBvyRWyEsbbxloI2yeU6RKL5k1BZPNQaLDyA/exec";

  const STORAGE_KEYS = {
    catalog: "crea3d_catalog_cache_v1",
    admin: "crea3d_admin_cache_v1",
    pwdHash: "crea3d_pwd_hash_v1",
    autoLock: "crea3d_auto_lock_v1",
    approvedOrders: "crea3d_approved_orders_v1",
    savedCart: "crea3d_saved_cart_v1",
    customerName: "crea3d_customer_name_v1",
    categoryOrder: "crea3d_category_order_v1",
    publicOrders: "crea3d_public_orders_v1"
  };

  const NEW_ORDER_TAG = "[NEW]";
  const CUSTOM_REQUEST_TAG = "[CUSTOM]";
  const MAX_SHEET_PHOTO_DATA_URL_CHARS = 36000;

  function loadApprovedOrders() {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.approvedOrders);
      const parsed = raw ? JSON.parse(raw) : [];
      return new Set(Array.isArray(parsed) ? parsed.filter((x) => typeof x === "string") : []);
    } catch {
      return new Set();
    }
  }

  function saveApprovedOrders(set) {
    try {
      localStorage.setItem(STORAGE_KEYS.approvedOrders, JSON.stringify(Array.from(set)));
    } catch {
      // Ignore storage quota/private mode errors
    }
  }

  function loadSavedCart() {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.savedCart);
      const parsed = raw ? JSON.parse(raw) : [];
      if (!Array.isArray(parsed)) return [];
      return parsed
        .filter((c) => c && typeof c.itemName === "string" && c.itemName.trim() && Number(c.qty) > 0)
        .map((c) => ({
          itemName: String(c.itemName).trim(),
          category: String(c.category || ""),
          photoUrl: String(c.photoUrl || ""),
          unitPrice: Math.max(0, Number(c.unitPrice) || 0),
          cost: Math.max(0, Number(c.cost) || 0),
          qty: Math.max(1, Math.floor(Number(c.qty) || 1)),
          color: String(c.color || ""),
          size: String(c.size || ""),
          printTime: String(c.printTime || "")
        }));
    } catch {
      return [];
    }
  }

  function persistCart(cart) {
    try {
      localStorage.setItem(STORAGE_KEYS.savedCart, JSON.stringify(cart || []));
    } catch {
      // Ignore storage quota errors
    }
  }

  function loadSavedCustomerName() {
    try {
      return localStorage.getItem(STORAGE_KEYS.customerName) || "";
    } catch {
      return "";
    }
  }

  function persistCustomerName(name) {
    try {
      localStorage.setItem(STORAGE_KEYS.customerName, String(name || ""));
    } catch {
      // Ignore storage quota errors
    }
  }

  const STATUS_LIST = ["Queued", "Printing", "Complete", "Delivered", "Paid"];
  const ACTIVE_STATUSES = ["Queued", "Printing", "Complete", "Delivered"];
  const STATUS_RANK = { Queued: 1, Printing: 2, Complete: 3, Delivered: 4, Paid: 5 };
  const NEXT_STATUS = {
    Queued: "Printing",
    Printing: "Complete",
    Complete: "Delivered",
    Delivered: "Paid",
    Paid: null
  };
  const STATUS_COLOR = {
    Queued: "#6b46c1",
    Printing: "#c25515",
    Complete: "#0b6e82",
    Delivered: "#1e5cb3",
    Paid: "#1b7e43"
  };

  const FILAMENT_COLORS = [
    { label: "Black", css: "#1E2024" },
    { label: "White", css: "#FFFFFF" },
    { label: "Teal", css: "#1D7A8C" },
    { label: "Orange", css: "#EA6D27" },
    { label: "Red", css: "#D32F2F" },
    { label: "Blue", css: "#1976D2" },
    { label: "Green", css: "#2E7D32" },
    { label: "Yellow", css: "#FBC02D" },
    { label: "Pink", css: "#EC407A" },
    { label: "Purple", css: "#7B1FA2" },
    { label: "Gray", css: "#78909C" },
    { label: "Silk Gold", css: "#D4AF37" },
    { label: "Multicolor", css: "conic-gradient(#EA6D27, #FBC02D, #2E7D32, #1D7A8C, #7B1FA2, #EA6D27)" }
  ];

  // Runtime state
  const state = {
    appMode: "CUSTOMER_ORDER", // CUSTOMER_ORDER | ADMIN_LOCK | ADMIN_DASHBOARD
    activeTab: "ORDERS",       // ORDERS | PAST_SALES | DATABASE | NEW_ORDER | STATS
    statsSubTab: "CATEGORIES", // CATEGORIES | MARGINS | SALES_LOG | SECURITY
    isSyncing: false,
    isUnlocking: false,
    loginError: "",
    autoLockOnExit: localStorage.getItem(STORAGE_KEYS.autoLock) === "1",

    items: [],
    categoryOrder: [],
    orders: [],
    pastSales: [],

    // Order entry & Public Tracker
    isGalleryMode: true,
    customerViewTab: "GALLERY", // "GALLERY" | "REVIEW" | "TRACKER"
    publicOrders: [],
    publicTrackerStatus: "IDLE", // "IDLE" | "READY" | "UNAVAILABLE" | "ERROR"
    publicTrackerError: "",
    isLoadingPublicOrders: false,
    publicOrdersUpdatedLabel: "",
    trackerSearch: "",
    trackerStatusFilter: null,
    selectedCategory: "All",
    itemSearch: "",
    isDropdownOpen: false,
    selectedItem: null,
    priceTier: "SALE",
    unitPriceInput: "0.00",
    quantity: 1,
    cart: loadSavedCart(),
    filamentColor: null,
    orderNote: loadSavedCustomerName(),
    orderOptionalNote: "",
    orderNoteError: "",
    expandedCartColorIdx: -1,
    submitBanner: "",
    lastSummary: null,
    isSubmitting: false,

    // Admin filters
    orderStatusFilter: null,
    orderSearch: "",
    isUpdatingFromCache: false,
    lastSyncedLabel: "",
    isSelectionMode: false,
    selectedRows: new Set(),
    approvedFingerprints: loadApprovedOrders(),
    pastSearch: "",
    dbSearch: "",
    dbCategory: "All",
    marginSearch: ""
  };

  let sessionPassword = "";
  let lastSyncMs = 0;
  let tempIdCounter = -1;
  let seqCounter = 1;
  let activeMutations = 0;
  let pendingSubmissions = 0;
  let isFetching = false;
  let hasFetchedPublicOrdersLive = false;
  const justAddedTimers = new Map();
  const justAddedItems = new Set();
  let savedCustomerName = loadSavedCustomerName();
  let lastServerSnapshot = null;
  let lastStatusTapMs = 0;
  let suppressNextAutoLock = false;
  let uploadTargetItem = null;
  let uploadingPhotoRowNumber = null;
  let inspectedDbRowNumber = null;
  let toastTimer = null;
  let mutationChain = Promise.resolve();

  // DOM refs
  const headerTitle = document.getElementById("headerTitle");
  const headerSubtitle = document.getElementById("headerSubtitle");
  const syncBtn = document.getElementById("syncBtn");
  const modeToggleBtn = document.getElementById("modeToggleBtn");
  const syncProgressBar = document.getElementById("syncProgressBar");
  const mainContent = document.getElementById("mainContent");
  const floatingCartBar = document.getElementById("floatingCartBar");
  const adminBottomNav = document.getElementById("adminBottomNav");
  const badgeOrders = document.getElementById("badgeOrders");
  const badgePast = document.getElementById("badgePast");
  const badgeCart = document.getElementById("badgeCart");
  const photoFileInput = document.getElementById("photoFileInput");
  const modalBackdrop = document.getElementById("modalBackdrop");
  const modalCard = document.getElementById("modalCard");
  const toastEl = document.getElementById("toast");

  // Inject quick "Customer Order Screen" storefront button in Admin header (no index.html edit needed)
  let customerViewHeaderBtn = document.getElementById("customerViewHeaderBtn");
  if (!customerViewHeaderBtn && syncBtn?.parentElement) {
    customerViewHeaderBtn = document.createElement("button");
    customerViewHeaderBtn.id = "customerViewHeaderBtn";
    customerViewHeaderBtn.type = "button";
    customerViewHeaderBtn.className = "icon-btn hidden";
    customerViewHeaderBtn.setAttribute("aria-label", "Customer Order Screen");
    customerViewHeaderBtn.setAttribute("title", "Customer Order Screen");
    customerViewHeaderBtn.innerHTML = `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M3 9l1.5-5h15L21 9"/><path d="M3 9a3 3 0 0 0 6 0 3 3 0 0 0 6 0 3 3 0 0 0 6 0"/><path d="M5 12v8h14v-8"/><path d="M10 20v-5h4v5"/></svg>`;
    syncBtn.parentElement.insertBefore(customerViewHeaderBtn, syncBtn);
  }

  function getNotActualSizeText() {
    const langs =
      Array.isArray(navigator.languages) && navigator.languages.length
        ? navigator.languages
        : [navigator.language || "en"];
    for (const raw of langs) {
      const code = String(raw || "").toLowerCase().split(/[-_]/)[0];
      if (code === "es") return "*no es tamaño real";
      if (code === "fr") return "*taille non réelle";
      if (code === "pt") return "*tamanho não real";
      if (code === "de") return "*nicht tatsächliche Größe";
      if (code === "it") return "*dimensione non reale";
      if (code === "ja") return "*実際のサイズではありません";
      if (code === "zh") return "*非实际尺寸";
      if (code === "en") return "*not actual size";
    }
    return "*not actual size";
  }

  // ---------- Utilities ----------

  function esc(val) {
    return String(val ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function safeUrl(url, width = 600) {
    const raw = String(url ?? "").trim();
    if (!raw) return "";
    if (raw.startsWith("data:image/")) {
      return raw;
    }
    if (raw.includes("google.com") || raw.includes("googleusercontent.com")) {
      const driveMatch =
        raw.match(/\/d\/([a-zA-Z0-9_-]{10,})/) ||
        raw.match(/[?&]id=([a-zA-Z0-9_-]{10,})/);
      if (driveMatch) {
        const w = Math.max(80, Math.min(1200, Math.round(Number(width) || 600)));
        return `https://drive.google.com/thumbnail?id=${driveMatch[1]}&sz=w${w}`;
      }
    }
    if (/^https?:\/\//i.test(raw)) {
      return raw;
    }
    return "";
  }

  function money(n) {
    const v = Number(n);
    if (!Number.isFinite(v)) return "$0";
    const cents = Math.round(v * 100);
    if (cents === 0) return "$0";
    return cents % 100 === 0 ? "$" + (cents / 100) : "$" + (cents / 100).toFixed(2);
  }

  function compactMoney(n) {
    return money(n);
  }

  function todayLabel() {
    const d = new Date();
    return `${d.getMonth() + 1}/${d.getDate()}/${d.getFullYear()}`;
  }

  function currentTimeLabel() {
    return new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  }

  const BLOCKED_TEST_NAMES = new Set([
    "test",
    "test user",
    "test customer",
    "test order",
    "qa test",
    "demo",
    "demo order",
    "testing",
    "tester",
    "user",
    "name",
    "none",
    "n/a",
    "na"
  ]);

  function isBlockedTestCustomerName(raw) {
    const cleaned = String(raw || "").trim().toLowerCase().replace(/\s+/g, " ");
    if (BLOCKED_TEST_NAMES.has(cleaned)) return true;
    if (
      cleaned.includes("test user") ||
      cleaned.includes("test customer") ||
      cleaned.includes("test order") ||
      cleaned.includes("qa test") ||
      cleaned.includes("demo order")
    ) {
      return true;
    }
    return /^(test|testing|tester|demo)\s*\d*$/.test(cleaned);
  }

  const EMBEDDED_PHOTO_REGEX = /\[IMG:([^\]]+)\]/gi;

  function extractEmbeddedOrderPhotoUrl(rawNote) {
    const text = String(rawNote || "");
    const m = text.match(/\[IMG:([^\]]+)\]/i);
    if (!m) return "";
    const val = String(m[1] || "").trim();
    return safeUrl(val);
  }

  function stripOrderNoteTags(rawNote) {
    return String(rawNote || "")
      .replace(EMBEDDED_PHOTO_REGEX, " ")
      .replace(/\[NEW\]\s*/gi, "")
      .replace(/\[CUSTOM\]\s*/gi, "")
      .replace(/\s{2,}/g, " ")
      .trim();
  }

  function appendEmbeddedOrderPhotoTag(note, photoUrl) {
    const clean = String(photoUrl || "").trim();
    if (!clean) return note;
    return `${note} [IMG:${clean}]`;
  }

  function looksLikeTestOrder(order) {
    const n = displayOrderNote(order).toLowerCase();
    return (
      n.includes("test user") ||
      n.includes("test customer") ||
      n.includes("test order") ||
      n.includes("qa test") ||
      n.includes("demo order") ||
      /\b(test|testing|tester)\b/.test(n)
    );
  }

  function isTaggedNewOrder(order) {
    return String(order?.note || "").toUpperCase().includes(NEW_ORDER_TAG);
  }

  function displayOrderNote(order) {
    return stripOrderNoteTags(order?.note);
  }

  function isCustomRequestOrder(order) {
    const cat = String(order?.category || "").toLowerCase();
    const note = String(order?.note || "").toUpperCase();
    const name = String(order?.name || "").trim().toLowerCase();
    return (
      cat === "custom" ||
      cat === "custom request" ||
      note.includes(CUSTOM_REQUEST_TAG) ||
      name.startsWith("custom request")
    );
  }

  function extractWhatsAppDigits(order) {
    const m = displayOrderNote(order).match(/WA:\s*([+\d\s\-()]{7,})/i);
    if (!m) return "";
    const digits = m[1].replace(/\D/g, "");
    return digits.length >= 7 ? digits : "";
  }

  function parseCustomRequestDetails(order) {
    const clean = displayOrderNote(order);
    const segments = clean
      .split(/\s*•\s*/)
      .map((s) => s.trim())
      .filter(Boolean);
    let customerName = "";
    let waDisplay = "";
    let waDigits = "";
    const colors = [];
    const descParts = [];

    for (const seg of segments) {
      if (/^WA:/i.test(seg)) {
        const raw = seg.slice(seg.indexOf(":") + 1).trim();
        waDisplay = raw;
        waDigits = raw.replace(/\D/g, "");
      } else if (/^Colors?:/i.test(seg)) {
        seg
          .slice(seg.indexOf(":") + 1)
          .split(",")
          .map((c) => c.trim())
          .filter(Boolean)
          .forEach((c) => colors.push(c));
      } else if (!customerName) {
        customerName = seg;
      } else {
        descParts.push(seg);
      }
    }

    return {
      customerName,
      waDisplay,
      waDigits: waDigits.length >= 7 ? waDigits : "",
      colors,
      description: descParts.join("\n")
    };
  }

  function approvalFingerprint(order) {
    const name = String(order?.name || "").trim().toLowerCase();
    const qty = Number(order?.qty || 0);
    const price = Number(order?.price || 0).toFixed(2);
    const date = String(order?.date || "").trim();
    const note = String(order?.note || "").trim();
    return `${name}|${qty}|${price}|${date}|${note}`;
  }

  function isOrderPendingReview(order) {
    return (
      order?.status === "Queued" &&
      isTaggedNewOrder(order) &&
      !state.approvedFingerprints.has(approvalFingerprint(order))
    );
  }

  function isMissingNameOrder(order) {
    return !displayOrderNote(order);
  }

  function extractPublicRequesterName(order) {
    const clean = displayOrderNote(order);
    if (!clean) return "Customer";
    const segments = clean
      .split(/\s*•\s*/)
      .map((s) => s.trim())
      .filter(Boolean);
    const candidate =
      segments.find(
        (seg) =>
          !/^(WA|Color|Colors|WhatsApp|Phone|Tel|Note):/i.test(seg)
      ) || "";
    const stripped = candidate
      .replace(/(?:WA|WhatsApp|Phone|Tel):\s*[+\d\s\-()]{5,}/gi, "")
      .replace(/\+?\d[\d\s\-()]{6,}\d/g, "")
      .replace(/\s{2,}/g, " ")
      .replace(/^[\s\-•,;|]+|[\s\-•,;|]+$/g, "")
      .trim();
    return (stripped || "Customer").slice(0, 36);
  }

  function extractRequestedColorTag(order) {
    const clean = displayOrderNote(order);
    if (!clean) return "";
    const colorSeg = clean
      .split(/\s*•\s*/)
      .map((s) => s.trim())
      .find((s) => /^Colors?:/i.test(s));
    if (!colorSeg) return "";
    return colorSeg.slice(colorSeg.indexOf(":") + 1).trim();
  }

  function getTrackerOrders() {
    if (state.publicTrackerStatus === "READY") {
      return state.publicOrders.filter((o) => o.status !== "Paid");
    }
    if (Array.isArray(state.orders) && state.orders.length > 0) {
      return state.orders.filter((o) => o.status !== "Paid");
    }
    return [];
  }

  function isTrackerUsingAdminPreview() {
    return (
      state.publicTrackerStatus !== "READY" &&
      state.publicOrders.length === 0 &&
      state.orders.some((o) => o.status !== "Paid")
    );
  }

  function categoryEmoji(cat) {
    const c = String(cat || "").toLowerCase();
    if (c.includes("holiday") || c.includes("christmas") || c.includes("grinch")) return "🎄";
    if (c.includes("keychain")) return "🔑";
    if (c.includes("toy") || c.includes("fidget") || c.includes("flex")) return "🧸";
    if (c.includes("anime") || c.includes("figure") || c.includes("hero")) return "🦸";
    if (c.includes("decor") || c.includes("home") || c.includes("vase")) return "🏠";
    if (c.includes("phone") || c.includes("tech")) return "📱";
    if (c.includes("custom")) return "✨";
    return "🧊";
  }

  function parseGrams(raw) {
    const m = String(raw ?? "").match(/(\d+(?:\.\d+)?)/);
    return m ? parseFloat(m[1]) : 0;
  }

  function parseDurationMinutes(raw) {
    const s = String(raw ?? "").trim().toLowerCase();
    if (!s) return 0;
    const colon = s.match(/^(\d+):(\d{1,2})$/);
    if (colon) return parseInt(colon[1], 10) * 60 + parseInt(colon[2], 10);
    let total = 0;
    const h = s.match(/(\d+(?:\.\d+)?)\s*(h|hr|hrs|hour|hours)/);
    const m = s.match(/(\d+(?:\.\d+)?)\s*(m|min|mins|minute|minutes)/);
    if (h) total += Math.round(parseFloat(h[1]) * 60);
    if (m) total += Math.round(parseFloat(m[1]));
    if (total === 0) {
      const plain = parseFloat(s);
      if (Number.isFinite(plain)) total = Math.round(plain <= 24 ? plain * 60 : plain);
    }
    return total;
  }

  function formatGrams(g) {
    if (g <= 0) return "0g";
    return g >= 1000 ? `${(g / 1000).toFixed(2)} kg` : `${Math.round(g)}g`;
  }

  function formatSpool(g) {
    if (g <= 0) return "No filament queued";
    return `~${(g / 1000).toFixed(2)} of a 1 kg spool`;
  }

  function formatDuration(mins) {
    if (mins <= 0) return "0m";
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    if (h === 0) return `${m}m`;
    if (m === 0) return `${h}h`;
    return `${h}h ${m}m`;
  }

  /**
   * Adds 1 hour of cleanup & assembly for every started 4-hour block of print time.
   * Example: 1h -> 2h, 2h30m -> 3h30m, 4h -> 5h, 5h -> 7h, 8h -> 10h.
   */
  function addCleanupBufferMinutes(printMinutes) {
    if (printMinutes <= 0) return 0;
    const cleanupHours = Math.max(1, Math.ceil(printMinutes / 240));
    return printMinutes + cleanupHours * 60;
  }

  function formatEstimatedBuildTime(rawPrintTime) {
    const rawMins = parseDurationMinutes(rawPrintTime);
    if (rawMins <= 0) return "";
    return `~${formatDuration(addCleanupBufferMinutes(rawMins))}`;
  }

  function formatTotalEstimatedBuildTime(cartItems) {
    const totalRaw = (cartItems || []).reduce(
      (sum, c) => sum + parseDurationMinutes(c.printTime) * (c.qty || 1),
      0
    );
    if (totalRaw <= 0) return "";
    return `~${formatDuration(addCleanupBufferMinutes(totalRaw))}`;
  }

  function enrichCartWithCatalog(cart, catalog) {
    if (!Array.isArray(cart) || !cart.length || !Array.isArray(catalog) || !catalog.length) return;
    let changed = false;
    cart.forEach((line) => {
      if (!line.printTime || !line.size || !line.photoUrl) {
        const lowerName = String(line.itemName || "").toLowerCase();
        const match =
          catalog.find(
            (it) =>
              String(it.name || "").toLowerCase() === lowerName &&
              (!line.category || String(it.category || "").toLowerCase() === String(line.category).toLowerCase())
          ) || catalog.find((it) => String(it.name || "").toLowerCase() === lowerName);
        if (match) {
          if (!line.size && match.size) { line.size = match.size; changed = true; }
          if (!line.printTime && match.time) { line.printTime = match.time; changed = true; }
          if (!line.photoUrl && match.photoUrl) { line.photoUrl = match.photoUrl; changed = true; }
        }
      }
    });
    if (changed) persistCart(cart);
  }

  function num(v) {
    if (typeof v === "number") return Number.isFinite(v) ? v : 0;
    const cleaned = String(v ?? "").replace(/[^0-9.-]/g, "");
    const parsed = parseFloat(cleaned);
    return Number.isFinite(parsed) ? parsed : 0;
  }

  function intNum(v, fallback = 1) {
    const parsed = parseInt(String(v ?? ""), 10);
    return Number.isFinite(parsed) ? parsed : fallback;
  }

  function showToast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.add("hidden"), 2800);
  }

  async function sha256(str) {
    if (window.crypto && crypto.subtle) {
      const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("crea3d:" + str));
      return Array.from(new Uint8Array(buf))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
    }
    return "fallback:" + str;
  }

  function queueMutation(fn) {
    const next = mutationChain.then(fn, fn);
    mutationChain = next.catch(() => {});
    return next;
  }

  function updateSyncFlags() {
    state.isSyncing = isFetching || activeMutations > 0;
    state.isSubmitting = pendingSubmissions > 0;
    syncProgressBar.classList.toggle("hidden", !state.isSyncing);
  }

  // ---------- Normalization & Cache ----------

  function normalizeItem(o, idx) {
    return {
      rowNumber: intNum(o?.rowNumber, idx + 2),
      name: String(o?.name ?? "").trim(),
      category: String(o?.category ?? "").trim() || "General",
      photoUrl: String(o?.photoUrl ?? "").trim(),
      size: String(o?.size ?? "").trim(),
      grams: String(o?.grams ?? "").trim(),
      time: String(o?.time ?? "").trim(),
      price: num(o?.price),
      amigo: num(o?.amigo),
      regular: num(o?.regular),
      cost: num(o?.cost)
    };
  }

  function normalizeOrder(o, idx, fallbackStatus) {
    const rawStatus = String(o?.status ?? "").trim();
    const matched = STATUS_LIST.find((s) => s.toLowerCase() === rawStatus.toLowerCase());
    return {
      rowNumber: intNum(o?.rowNumber, idx + 2),
      name: String(o?.name ?? "").trim(),
      category: String(o?.category ?? "").trim(),
      photoUrl: String(o?.photoUrl ?? "").trim(),
      qty: Math.max(1, intNum(o?.qty, 1)),
      price: num(o?.price),
      profit: num(o?.profit),
      status: matched || fallbackStatus,
      date: String(o?.date ?? "").trim(),
      paidDate: String(o?.paidDate ?? "").trim(),
      note: String(o?.note ?? "").trim()
    };
  }

  function cleanCategoryOrder(raw) {
    if (!Array.isArray(raw)) return [];
    const seen = new Set();
    const out = [];
    raw.forEach((entry) => {
      const trimmed = String(entry || "").trim();
      if (!trimmed || trimmed.toLowerCase() === "all") return;
      const key = trimmed.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        out.push(trimmed);
      }
    });
    return out;
  }

  function sortItemsByCategoryOrder(items, categoryOrder) {
    if (!Array.isArray(items) || items.length <= 1 || !Array.isArray(categoryOrder) || !categoryOrder.length) {
      return Array.isArray(items) ? items : [];
    }
    const rank = new Map();
    categoryOrder.forEach((cat, idx) => {
      const key = String(cat || "").trim().toLowerCase();
      if (key && !rank.has(key)) rank.set(key, idx);
    });
    return items
      .map((item, idx) => ({ item, idx }))
      .sort((a, b) => {
        const ra = rank.has(String(a.item.category || "").trim().toLowerCase())
          ? rank.get(String(a.item.category || "").trim().toLowerCase())
          : 999999;
        const rb = rank.has(String(b.item.category || "").trim().toLowerCase())
          ? rank.get(String(b.item.category || "").trim().toLowerCase())
          : 999999;
        return ra - rb || a.idx - b.idx;
      })
      .map((x) => x.item);
  }

  function saveCategoryOrderCache(order) {
    try {
      localStorage.setItem(STORAGE_KEYS.categoryOrder, JSON.stringify(cleanCategoryOrder(order)));
    } catch (_) {}
  }

  function loadCategoryOrderCache() {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.categoryOrder);
      return raw ? cleanCategoryOrder(JSON.parse(raw)) : [];
    } catch (_) {
      return [];
    }
  }

  function normalizeSnapshot(obj) {
    const hasCategoryOrderField = Boolean(obj && Object.prototype.hasOwnProperty.call(obj, "categoryOrder"));
    const categoryOrder = hasCategoryOrderField ? cleanCategoryOrder(obj.categoryOrder) : [];
    return {
      items: Array.isArray(obj?.items) ? obj.items.map(normalizeItem) : [],
      orders: Array.isArray(obj?.orders)
        ? obj.orders.map((o, i) => normalizeOrder(o, i, "Queued"))
        : [],
      pastSales: Array.isArray(obj?.pastSales)
        ? obj.pastSales.map((o, i) => normalizeOrder(o, i, "Paid"))
        : [],
      categoryOrder,
      hasCategoryOrderField
    };
  }

  function saveAdminCache(snap) {
    try {
      localStorage.setItem(STORAGE_KEYS.admin, JSON.stringify(snap));
      localStorage.setItem(STORAGE_KEYS.catalog, JSON.stringify(snap.items));
      if (snap?.hasCategoryOrderField || (Array.isArray(snap?.categoryOrder) && snap.categoryOrder.length)) {
        saveCategoryOrderCache(snap.categoryOrder);
      }
    } catch (_) {}
  }

  function loadAdminCache() {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.admin);
      return raw ? normalizeSnapshot(JSON.parse(raw)) : null;
    } catch (_) {
      return null;
    }
  }

  function saveCatalogCache(items) {
    try {
      const serialized = JSON.stringify(items);
      if (localStorage.getItem(STORAGE_KEYS.catalog) !== serialized) {
        localStorage.setItem(STORAGE_KEYS.catalog, serialized);
      }
    } catch (_) {}
  }

  function loadCatalogCache() {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.catalog);
      return raw ? JSON.parse(raw).map(normalizeItem) : [];
    } catch (_) {
      return [];
    }
  }

  function savePublicOrdersCache(orders) {
    try {
      const serialized = JSON.stringify(orders || []);
      if (localStorage.getItem(STORAGE_KEYS.publicOrders) !== serialized) {
        localStorage.setItem(STORAGE_KEYS.publicOrders, serialized);
      }
    } catch (_) {}
  }

  function loadPublicOrdersCache() {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.publicOrders);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed)
        ? parsed.map((o, i) => normalizeOrder(o, i, "Queued")).filter((o) => o.status !== "Paid")
        : [];
    } catch (_) {
      return [];
    }
  }

  function dataSignature(val) {
    try {
      return JSON.stringify(val);
    } catch (_) {
      return "";
    }
  }

  async function consumeCatalogPreload() {
    if (window.__crea3dPreloadUrl !== API_URL || !window.__crea3dCatalogPreload) {
      return null;
    }
    const pending = window.__crea3dCatalogPreload;
    window.__crea3dCatalogPreload = null;
    try {
      const res = await pending;
      return res && typeof res === "object" ? res : null;
    } catch (_) {
      return null;
    }
  }

  // ---------- Live Apps Script RPC ----------

  async function rpcCall(action, data = {}) {
    const res = await fetch(API_URL, {
      method: "POST",
      cache: "no-store",
      headers: { "Content-Type": "text/plain; charset=utf-8" },
      body: JSON.stringify({ ...data, action }),
      redirect: "follow"
    });
    if (!res.ok) throw new Error(`Server returned HTTP ${res.status}`);
    const text = await res.text();
    let root;
    try {
      root = JSON.parse(text);
    } catch (_) {
      throw new Error("Server did not return JSON.");
    }
    if (!root.ok) throw new Error(root.error || "Request failed");
    return root.result;
  }

  function ordersMatchFingerprint(a, b) {
    return (
      a.name.toLowerCase() === b.name.toLowerCase() &&
      a.qty === b.qty &&
      Math.abs(a.price - b.price) < 0.01 &&
      a.note === b.note &&
      a.date === b.date
    );
  }

  function resolveRowNumber(order, latestList) {
    if (!Array.isArray(latestList) || latestList.length === 0) return order.rowNumber;
    const exactFp = latestList.find(
      (o) => o.rowNumber === order.rowNumber && ordersMatchFingerprint(o, order)
    );
    if (exactFp) return exactFp.rowNumber;
    const fpOnly = latestList.find((o) => ordersMatchFingerprint(o, order));
    if (fpOnly) return fpOnly.rowNumber;
    const exact = latestList.find(
      (o) => o.rowNumber === order.rowNumber && o.name.toLowerCase() === order.name.toLowerCase()
    );
    if (exact) return exact.rowNumber;
    const soft = latestList.find(
      (o) =>
        o.name.toLowerCase() === order.name.toLowerCase() &&
        o.qty === order.qty &&
        Math.abs(o.price - order.price) < 0.01
    );
    return soft ? soft.rowNumber : order.rowNumber;
  }

  async function deleteOrderWithShiftRetry(pwd, target) {
    const preOrders = lastServerSnapshot?.orders || [];
    const preMatchCount = preOrders.filter((o) => ordersMatchFingerprint(o, target)).length;
    const firstRow = resolveRowNumber(target, preOrders);
    let res = await rpcCall("deleteOrderRow", {
      password: pwd,
      rowNumber: firstRow,
      expectedName: target.name
    });
    let snap = normalizeSnapshot(res);
    lastServerSnapshot = snap;
    saveAdminCache(snap);

    if (preMatchCount > 0) {
      const remaining = snap.orders.filter((o) => ordersMatchFingerprint(o, target));
      if (remaining.length >= preMatchCount) {
        const shifted = remaining.find((o) => o.rowNumber !== firstRow);
        if (shifted) {
          res = await rpcCall("deleteOrderRow", {
            password: pwd,
            rowNumber: shifted.rowNumber,
            expectedName: shifted.name
          });
          snap = normalizeSnapshot(res);
          lastServerSnapshot = snap;
          saveAdminCache(snap);
        }
        const afterCount = snap.orders.filter((o) => ordersMatchFingerprint(o, target)).length;
        if (afterCount >= preMatchCount) {
          throw new Error("Order shifted on Google Sheet — please refresh and delete again.");
        }
      }
    }
    return snap;
  }

  // ---------- Derived Metrics ----------

  function getCategories() {
    const seen = new Set();
    const out = ["All"];
    state.items.forEach((it) => {
      if (it.category && !seen.has(it.category)) {
        seen.add(it.category);
        out.push(it.category);
      }
    });
    return out;
  }

  function normalizeItemKey(raw) {
    return String(raw || "").trim().toLowerCase().replace(/\s+/g, " ");
  }

  function singularizeWord(w) {
    if (w.length > 4 && w.endsWith("ies")) return w.slice(0, -3) + "y";
    if (
      w.length > 4 &&
      w.endsWith("es") &&
      (w.endsWith("ses") || w.endsWith("xes") || w.endsWith("zes") || w.endsWith("ches") || w.endsWith("shes"))
    ) {
      return w.slice(0, -2);
    }
    if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss")) return w.slice(0, -1);
    return w;
  }

  function stemItemKey(raw) {
    return normalizeItemKey(raw).split(" ").map(singularizeWord).join(" ");
  }

  function matchesCatalogUnitPrice(item, unitPrice) {
    if (!(unitPrice > 0)) return false;
    return (
      Math.abs(item.price - unitPrice) < 0.01 ||
      (item.amigo > 0 && Math.abs(item.amigo - unitPrice) < 0.01) ||
      (item.regular > 0 && Math.abs(item.regular - unitPrice) < 0.01)
    );
  }

  let catalogLookupCache = { itemsRef: null, byExact: new Map(), byStem: new Map(), entries: [] };

  function getCatalogLookup() {
    if (catalogLookupCache.itemsRef === state.items) return catalogLookupCache;
    const byExact = new Map();
    const byStem = new Map();
    const entries = [];
    for (let i = 0; i < state.items.length; i++) {
      const it = state.items[i];
      const exactKey = normalizeItemKey(it.name);
      const stemKey = stemItemKey(exactKey);
      if (exactKey) {
        let arr = byExact.get(exactKey);
        if (!arr) { arr = []; byExact.set(exactKey, arr); }
        arr.push(it);
      }
      if (stemKey) {
        let arr = byStem.get(stemKey);
        if (!arr) { arr = []; byStem.set(stemKey, arr); }
        arr.push(it);
      }
      const words = new Set(stemKey.split(" ").filter((w) => w.length >= 2));
      entries.push({ item: it, words });
    }
    catalogLookupCache = { itemsRef: state.items, byExact, byStem, entries };
    return catalogLookupCache;
  }

  function findCatalogItem(order) {
    const normOrder = normalizeItemKey(order?.name);
    if (!normOrder) return null;
    const lookup = getCatalogLookup();
    const normCat = String(order?.category || "").trim().toLowerCase();
    const qty = Number(order?.qty || 1);
    const price = Number(order?.price || 0);
    const unitPrice = qty > 0 ? price / qty : price;

    const pickBest = (candidates) => {
      if (!candidates || !candidates.length) return null;
      if (candidates.length === 1) return candidates[0];
      const byCat = normCat
        ? candidates.filter((it) => String(it.category || "").trim().toLowerCase() === normCat)
        : [];
      const catPool = byCat.length ? byCat : candidates;
      if (catPool.length === 1) return catPool[0];
      const byPrice = unitPrice > 0 ? catPool.filter((it) => matchesCatalogUnitPrice(it, unitPrice)) : [];
      const pricePool = byPrice.length ? byPrice : catPool;
      if (pricePool.length === 1) return pricePool[0];
      const withPhoto = pricePool.filter((it) => !!safeUrl(it.photoUrl));
      const finalPool = withPhoto.length ? withPhoto : pricePool;
      return finalPool.reduce((best, cur) => (cur.name.length < best.name.length ? cur : best));
    };

    // 1. Exact name match (O(1))
    const exactPick = pickBest(lookup.byExact.get(normOrder));
    if (exactPick) return exactPick;

    // 2. Singular/plural stemmed match (O(1), e.g. "Eggs" -> "Egg")
    const stemmedOrder = stemItemKey(normOrder);
    const stemPick = pickBest(lookup.byStem.get(stemmedOrder));
    if (stemPick) return stemPick;

    // 3. Word-level match for renamed/expanded catalog entries (e.g. "Pooh" -> "pooh standing")
    if (normOrder.length >= 3) {
      const orderWords = stemmedOrder.split(" ").filter((w) => w.length >= 2);
      if (orderWords.length > 0) {
        const containing = [];
        for (let i = 0; i < lookup.entries.length; i++) {
          const entry = lookup.entries[i];
          if (orderWords.every((w) => entry.words.has(w))) {
            containing.push(entry.item);
          }
        }
        const containPick = pickBest(containing);
        if (containPick) return containPick;
      }
    }
    return null;
  }

  function resolveOrderPhotoUrl(order) {
    if (safeUrl(order?.photoUrl)) return order.photoUrl;
    const embedded = extractEmbeddedOrderPhotoUrl(order?.note);
    if (embedded) return embedded;
    const matched = findCatalogItem(order);
    return matched?.photoUrl || "";
  }

  function computeWorkload() {
    const pending = state.orders.filter(
      (o) => !isOrderPendingReview(o) && (o.status === "Queued" || o.status === "Printing")
    );
    let totalGrams = 0;
    let totalMinutes = 0;
    pending.forEach((o) => {
      const it = findCatalogItem(o);
      if (it) {
        totalGrams += parseGrams(it.grams) * o.qty;
        totalMinutes += parseDurationMinutes(it.time) * o.qty;
      }
    });
    return {
      orderCount: pending.length,
      units: pending.reduce((s, o) => s + o.qty, 0),
      totalGrams,
      totalMinutes
    };
  }

  function computeBatchSummary() {
    const map = new Map();
    state.orders
      .filter((o) => !isOrderPendingReview(o) && (o.status === "Queued" || o.status === "Printing"))
      .forEach((o) => {
        const key = o.name.trim().toLowerCase();
        if (!map.has(key)) {
          map.set(key, {
            itemName: o.name.trim(),
            totalUnits: 0,
            orderCount: 0,
            queuedUnits: 0,
            printingUnits: 0
          });
        }
        const entry = map.get(key);
        entry.totalUnits += o.qty;
        entry.orderCount += 1;
        if (o.status === "Queued") entry.queuedUnits += o.qty;
        if (o.status === "Printing") entry.printingUnits += o.qty;
      });
    return Array.from(map.values()).sort(
      (a, b) => b.totalUnits - a.totalUnits || a.itemName.localeCompare(b.itemName)
    );
  }

  function cartTotalUnits() {
    return state.cart.reduce((s, c) => s + c.qty, 0);
  }

  function cartTotalAmount() {
    return state.cart.reduce((s, c) => s + c.unitPrice * c.qty, 0);
  }

  function currentUnitPrice() {
    const p = parseFloat(state.unitPriceInput);
    return Number.isFinite(p) && p >= 0 ? p : 0;
  }

  function displayOrderTotal() {
    return state.cart.length > 0 ? cartTotalAmount() : currentUnitPrice() * state.quantity;
  }

  // ---------- Modals ----------

  function closeBreakdownPhotoOverlay() {
    const existing = document.getElementById("breakdownPhotoOverlay");
    if (existing) existing.remove();
  }

  function openBreakdownPhotoOverlay(imgSrc, itemName) {
    closeBreakdownPhotoOverlay();
    const overlay = document.createElement("div");
    overlay.id = "breakdownPhotoOverlay";
    overlay.className = "photo-zoom-overlay";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-label", `${itemName} enlarged photo`);
    overlay.innerHTML = `
      <div class="photo-zoom-frame">
        <img src="${esc(imgSrc)}" alt="${esc(itemName)}" />
        <span class="lightbox-not-actual-size">${esc(getNotActualSizeText())}</span>
      </div>
      <div class="photo-zoom-caption">
        <div class="photo-zoom-title">${esc(itemName)}</div>
        <div class="photo-zoom-hint">Tap anywhere to return</div>
      </div>
    `;
    overlay.onclick = () => closeBreakdownPhotoOverlay();
    document.body.appendChild(overlay);
  }

  function closeModal() {
    closeBreakdownPhotoOverlay();
    modalBackdrop.classList.add("hidden");
    modalBackdrop.classList.remove("lightbox-mode", "sheet-mode");
    modalCard.classList.remove("lightbox-card", "sheet-card", "custom-req-modal");
    inspectedDbRowNumber = null;
    modalCard.innerHTML = "";
  }

  function openModal(html, onBind) {
    modalBackdrop.classList.remove("lightbox-mode", "sheet-mode");
    modalCard.classList.remove("lightbox-card", "sheet-card", "custom-req-modal");
    inspectedDbRowNumber = null;
    modalCard.innerHTML = html;
    modalBackdrop.classList.remove("hidden");
    if (onBind) onBind(modalCard);
  }

  function openItemBreakdownSheet(item) {
    if (!item) return;
    inspectedDbRowNumber = item.rowNumber;
    const unitCost = Math.max(0, Number(item.cost || 0));
    const parsedG = parseGrams(item.grams);
    const materialDisplay = parsedG > 0 ? formatGrams(parsedG) : (item.grams ? String(item.grams).trim() : "—");
    const materialSub = parsedG > 0
      ? `${((parsedG / 1000) * 100 >= 1 ? ((parsedG / 1000) * 100).toFixed(0) : ((parsedG / 1000) * 100).toFixed(1))}% of 1kg`
      : "Filament";
    const parsedM = parseDurationMinutes(item.time);
    const timeDisplay = parsedM > 0 ? formatDuration(parsedM) : (item.time ? String(item.time).trim() : "—");
    const costDisplay = unitCost > 0 ? money(unitCost) : "—";

    const rawTiers = [
      { key: "sale", label: "Sale", price: Number(item.price || 0) },
      { key: "amigo", label: "Amigo", price: Number(item.amigo || 0) },
      { key: "regular", label: "Regular", price: Number(item.regular || 0) }
    ].map((t) => {
      const configured = t.price > 0;
      const profit = configured ? t.price - unitCost : 0;
      const belowCost = configured && profit < 0;
      const marginPct = configured ? (profit / t.price) * 100 : 0;
      const costPct = configured && t.price > 0 ? (unitCost / t.price) * 100 : 0;
      const costRatio = configured ? Math.min(100, Math.max(0, (unitCost / t.price) * 100)) : 0;
      const profitRatio = configured ? (belowCost ? 100 : Math.max(0, 100 - costRatio)) : 0;
      return { ...t, configured, profit, belowCost, marginPct, costPct, costRatio, profitRatio };
    });

    const positiveTiers = rawTiers.filter((t) => t.configured && t.profit > 0);
    const bestTierKey = positiveTiers.length
      ? positiveTiers.reduce((best, cur) => (cur.marginPct > best.marginPct ? cur : best)).key
      : null;

    const imgSrc = safeUrl(item.photoUrl, 240);
    const fullImgSrc = safeUrl(item.photoUrl, 800);
    const isUploading = uploadingPhotoRowNumber === item.rowNumber;

    modalBackdrop.classList.remove("lightbox-mode");
    modalCard.classList.remove("lightbox-card");
    modalBackdrop.classList.add("sheet-mode");
    modalCard.classList.add("sheet-card");

    modalCard.innerHTML = `
      <div class="sheet-handle"></div>
      <div class="sheet-hero">
        <div class="sheet-hero-thumb${imgSrc ? " tappable" : ""}" id="sheetHeroThumb"${imgSrc ? ' role="button" tabindex="0" aria-label="Enlarge photo"' : ""}>
          ${
            imgSrc
              ? `<img src="${esc(imgSrc)}" alt="${esc(item.name)}" decoding="async" />`
              : `<span style="font-size:34px;">${categoryEmoji(item.category)}</span>`
          }
        </div>
        <div class="flex-1" style="min-width:0;">
          <div class="row" style="gap:6px;flex-wrap:wrap;margin-bottom:5px;">
            <span class="pill" style="background:var(--ice);color:var(--teal);">${esc(item.category || "Catalog")}</span>
            ${item.size ? `<span class="pill" style="background:var(--surface-alt);color:var(--muted);">${esc(String(item.size).trim())}</span>` : ""}
          </div>
          <h2 style="font-size:20px;line-height:1.2;color:var(--text);margin:0;">${esc(item.name)}</h2>
          <div class="muted small" style="margin-top:2px;">Row #${item.rowNumber}</div>
        </div>
        <button type="button" class="sheet-close-btn" id="sheetCloseIcon" aria-label="Close breakdown">×</button>
      </div>

      <div class="sheet-bento">
        <div class="bento-tile material">
          <div class="bento-label">Material</div>
          <div class="bento-value">${esc(materialDisplay)}</div>
          <div class="bento-sub">${esc(materialSub)}</div>
        </div>
        <div class="bento-tile time">
          <div class="bento-label">Print Time</div>
          <div class="bento-value">${esc(timeDisplay)}</div>
          <div class="bento-sub">Est. time</div>
        </div>
        <div class="bento-tile cost">
          <div class="bento-label">Your Cost</div>
          <div class="bento-value notranslate" translate="no">${esc(costDisplay)}</div>
          <div class="bento-sub">Per unit</div>
        </div>
      </div>

      <div class="tier-section-head">
        <span class="bold" style="font-size:15px;color:var(--text);">Pricing Tiers &amp; Margins</span>
        <span class="tier-legend">
          <span><span class="legend-dot" style="background:var(--orange);"></span>Cost</span>
          <span><span class="legend-dot" style="background:var(--paid-fg);"></span>Profit</span>
        </span>
      </div>

      <div class="tier-list">
        ${rawTiers
          .map((t) => {
            const isBest = t.key === bestTierKey;
            const cls = `tier-card${isBest ? " best-margin" : t.belowCost ? " below-cost" : ""}`;
            const profitText = t.belowCost
              ? `Loss: -${money(Math.abs(t.profit))} (${Math.round(t.marginPct)}%)`
              : `Profit: +${money(t.profit)} (${Math.round(t.marginPct)}%)`;
            return `
              <div class="${cls}">
                <div class="tier-top">
                  <div class="tier-badges">
                    <span class="tier-pill ${t.key}">${esc(t.label)}</span>
                    ${isBest ? `<span class="tier-pill best">↗ Best Margin</span>` : ""}
                    ${t.belowCost ? `<span class="tier-pill loss">↘ Below cost</span>` : ""}
                  </div>
                  <div class="tier-price notranslate ${t.configured ? "" : "unset"}" translate="no">
                    ${t.configured ? money(t.price) : "Not set"}
                  </div>
                </div>
                ${
                  t.configured
                    ? `<div class="tier-bar-track">
                        ${
                          t.belowCost
                            ? `<div class="tier-bar-seg loss" data-bar-target="100" style="width:0%;"></div>`
                            : `<div class="tier-bar-seg cost" data-bar-target="${t.costRatio.toFixed(1)}" style="width:0%;"></div>
                               <div class="tier-bar-seg profit" data-bar-target="${t.profitRatio.toFixed(1)}" style="width:0%;"></div>`
                        }
                      </div>
                      <div class="tier-meta">
                        <span class="cost-txt notranslate" translate="no">Cost: ${money(unitCost)} (${Math.round(t.costPct)}%)</span>
                        <span class="${t.belowCost ? "loss-txt" : "profit-txt"} notranslate" translate="no">${profitText}</span>
                      </div>`
                    : ""
                }
              </div>`;
          })
          .join("")}
      </div>

      <div class="sheet-footer">
        <button type="button" class="btn btn-outline" id="sheetEditItemBtn" ${isUploading ? "disabled" : ""}>✏️ Edit</button>
        <button type="button" class="btn btn-primary" id="sheetUpdatePhotoBtn" ${isUploading ? "disabled" : ""}>
          ${isUploading ? "Uploading…" : "📷 Photo"}
        </button>
      </div>
    `;

    modalBackdrop.classList.remove("hidden");

    // Animate dual-segment bars smoothly on open
    requestAnimationFrame(() => {
      modalCard.querySelectorAll("[data-bar-target]").forEach((el) => {
        el.style.width = `${el.dataset.barTarget}%`;
      });
    });

    const heroThumb = modalCard.querySelector("#sheetHeroThumb");
    const closeIcon = modalCard.querySelector("#sheetCloseIcon");
    const editBtn = modalCard.querySelector("#sheetEditItemBtn");
    const photoBtn = modalCard.querySelector("#sheetUpdatePhotoBtn");
    if (heroThumb && imgSrc) {
      const openBig = () => openBreakdownPhotoOverlay(fullImgSrc || imgSrc, item.name);
      heroThumb.onclick = openBig;
      heroThumb.onkeydown = (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          openBig();
        }
      };
    }
    if (closeIcon) closeIcon.onclick = closeModal;
    if (editBtn) editBtn.onclick = () => openCatalogItemEditorSheet(item);
    if (photoBtn) {
      photoBtn.onclick = () => {
        uploadTargetItem = item;
        suppressNextAutoLock = true;
        photoFileInput.click();
      };
    }
  }

  function openPhotoPreview(item) {
    const imgSrc = safeUrl(item.photoUrl, 400);
    const hiResSrc = safeUrl(item.photoUrl, 800);
    const isAdmin = state.appMode === "ADMIN_DASHBOARD";
    const estTime = formatEstimatedBuildTime(item.time);
    const inCart = state.cart
      .filter((c) => c.itemName === item.name)
      .reduce((sum, c) => sum + c.qty, 0);

    modalBackdrop.classList.add("lightbox-mode");
    modalCard.classList.add("lightbox-card");
    modalCard.innerHTML = `
      <div class="lightbox-media" id="lbMedia">
        ${
          imgSrc
            ? `<img src="${esc(imgSrc)}" alt="${esc(item.name)}" class="lightbox-img" id="lbImg" decoding="async" />`
            : `<span class="gallery-placeholder" style="font-size:64px;">${categoryEmoji(item.category)}</span>`
        }
        <span id="lbCartBadge" class="cart-badge-pill lightbox-badge${inCart > 0 ? "" : " hidden"}">${inCart} in order</span>
        <button type="button" class="lightbox-close" id="lbCloseBtn" aria-label="Close photo preview">✕</button>
        ${imgSrc ? `<span class="lightbox-not-actual-size">${esc(getNotActualSizeText())}</span>` : ""}
        ${imgSrc ? `<div class="lightbox-hint" id="lbHint">Pinch or double-tap</div>` : ""}
      </div>
      <div class="lightbox-body">
        <div class="lightbox-header">
          <div class="flex-1">
            <div class="lightbox-title">${esc(item.name)}</div>
            <div class="muted small">${esc(item.category)}</div>
          </div>
          <span class="lightbox-price notranslate" translate="no">${money(item.price)}</span>
        </div>
        ${
          item.size || estTime
            ? `<div class="lightbox-meta-pills">
                ${item.size ? `<span class="meta-pill meta-pill-size">📏 Size: ${esc(item.size)}</span>` : ""}
                ${estTime ? `<span class="meta-pill meta-pill-time">⏱ Est. ${esc(estTime)} incl. cleanup</span>` : ""}
              </div>`
            : ""
        }
        <div class="lightbox-actions">
          <button type="button" class="btn btn-text" id="lbFormBtn">${isAdmin ? "Order Form" : "Review Order"}</button>
          <button type="button" class="btn btn-orange flex-1" id="lbAddBtn">+ Add to Order</button>
        </div>
      </div>
    `;
    modalBackdrop.classList.remove("hidden");

    const closeBtn = modalCard.querySelector("#lbCloseBtn");
    if (closeBtn) closeBtn.onclick = closeModal;

    const formBtn = modalCard.querySelector("#lbFormBtn");
    if (formBtn) {
      formBtn.onclick = () => {
        closeModal();
        if (isAdmin) {
          chooseItem(item);
        }
        state.isGalleryMode = false;
        render();
      };
    }

    const addBtn = modalCard.querySelector("#lbAddBtn");
    if (addBtn) {
      addBtn.onclick = () => {
        quickAddToCart(item);
        const updatedQty = state.cart
          .filter((c) => c.itemName === item.name)
          .reduce((sum, c) => sum + c.qty, 0);
        const badge = modalCard.querySelector("#lbCartBadge");
        if (badge) {
          badge.textContent = `${updatedQty} in order`;
          badge.classList.remove("hidden");
        }
        addBtn.textContent = "✓ Added!";
        addBtn.classList.add("added-flash");
        setTimeout(() => {
          if (modalCard.contains(addBtn)) {
            addBtn.textContent = "+ Add to Order";
            addBtn.classList.remove("added-flash");
          }
        }, 1050);
      };
    }

    const mediaEl = modalCard.querySelector("#lbMedia");
    const imgEl = modalCard.querySelector("#lbImg");
    const hintEl = modalCard.querySelector("#lbHint");
    let zoomed = false;
    let lastTap = 0;
    let singleTapTimer = null;

    if (mediaEl) {
      mediaEl.addEventListener("click", (e) => {
        if (e.target.closest("#lbCloseBtn") || e.target.closest("#lbCartBadge")) return;
        if (e.target === mediaEl && !zoomed) {
          closeModal();
        }
      });
    }

    if (imgEl) {
      const toggleZoom = () => {
        if (singleTapTimer) {
          clearTimeout(singleTapTimer);
          singleTapTimer = null;
        }
        zoomed = !zoomed;
        imgEl.classList.toggle("zoomed", zoomed);
        if (hintEl) hintEl.classList.toggle("hidden", zoomed);
      };
      imgEl.addEventListener("dblclick", (e) => {
        e.preventDefault();
        toggleZoom();
      });
      imgEl.addEventListener("click", (e) => {
        if (zoomed) return;
        if (singleTapTimer) {
          clearTimeout(singleTapTimer);
          singleTapTimer = null;
          return;
        }
        singleTapTimer = setTimeout(() => {
          singleTapTimer = null;
          if (!zoomed && !modalBackdrop.classList.contains("hidden")) {
            closeModal();
          }
        }, 280);
      });
      imgEl.addEventListener("touchend", (e) => {
        if (e.touches && e.touches.length > 0) return;
        const now = Date.now();
        if (now - lastTap < 300) {
          e.preventDefault();
          toggleZoom();
          lastTap = 0;
        } else {
          lastTap = now;
        }
      });

      if (hiResSrc && hiResSrc !== imgSrc) {
        const hiImg = new Image();
        hiImg.decoding = "async";
        hiImg.onload = () => {
          if (modalCard.contains(imgEl) && imgEl.getAttribute("src") === imgSrc) {
            imgEl.src = hiResSrc;
          }
        };
        hiImg.src = hiResSrc;
      }
    }
  }

  function closeOrderPhotoOverlay() {
    const existing = document.getElementById("orderPhotoOverlay");
    if (existing) existing.remove();
  }

  function openOrderPhotoOverlay(photoUrl, title, subtitle = "") {
    const src = safeUrl(photoUrl, 800);
    if (!src) return;
    closeOrderPhotoOverlay();
    const overlay = document.createElement("div");
    overlay.id = "orderPhotoOverlay";
    overlay.className = "photo-zoom-overlay";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("aria-label", title ? `Photo of ${title}` : "Order photo preview");
    overlay.innerHTML = `
      <div class="photo-zoom-frame">
        <img src="${esc(src)}" alt="${esc(title || "Order photo")}" />
      </div>
      <div class="photo-zoom-caption">
        ${title ? `<div class="photo-zoom-title">${esc(title)}</div>` : ""}
        ${subtitle ? `<div class="small" style="color:rgba(255,255,255,0.82);margin-top:4px;">${esc(subtitle)}</div>` : ""}
        <div class="photo-zoom-hint">Tap anywhere to close</div>
      </div>
    `;
    overlay.onclick = closeOrderPhotoOverlay;
    document.body.appendChild(overlay);
  }

  function openCustomRequestReviewModal(order, isPending) {
    if (!order) return;
    const details = parseCustomRequestDetails(order);
    const photoUrl = resolveOrderPhotoUrl(order);
    const safePhoto = safeUrl(photoUrl);
    const isPendingSave = order.rowNumber < 0;

    modalBackdrop.classList.remove("lightbox-mode", "sheet-mode");
    modalCard.classList.remove("lightbox-card", "sheet-card");
    modalCard.classList.add("custom-req-modal");
    inspectedDbRowNumber = null;

    const colorChipsHtml = details.colors
      .map((name) => {
        const fc = FILAMENT_COLORS.find((c) => c.label.toLowerCase() === name.toLowerCase());
        return `<span class="chip active" style="cursor:default;min-height:30px;padding:4px 10px;">
          ${fc ? `<span class="swatch-dot" style="background:${fc.css};width:11px;height:11px;"></span>` : ""}
          <span>${esc(name)}</span>
        </span>`;
      })
      .join("");

    modalCard.innerHTML = `
      <div class="modal-header-row">
        <div>
          <h2 style="margin:0;color:var(--teal);font-size:20px;">${esc(order.name)}</h2>
          <div class="row" style="gap:6px;margin-top:3px;flex-wrap:wrap;">
            <span class="muted small">${esc([order.date, `×${order.qty}`].filter(Boolean).join(" • "))}</span>
            <span class="pill ${isPending ? "pill-new" : "pill-custom"}">${isPending ? "Pending Review" : esc(order.status)}</span>
          </div>
        </div>
        <button type="button" class="icon-btn-close" id="crrCloseBtn" aria-label="Close review">✕</button>
      </div>

      <div class="stack-sm" style="margin-top:12px;">
        ${
          safePhoto
            ? `<button type="button" class="cr-review-hero" id="crrHeroPhotoBtn" aria-label="Expand reference photo">
                <img src="${esc(safePhoto)}" alt="Custom request reference photo" />
              </button>`
            : `<div class="cr-review-no-photo">No reference photo attached</div>`
        }

        <div class="cr-review-box">
          <div class="cr-review-label">Customer &amp; Contact</div>
          <div class="bold" style="font-size:15.5px;">👤 ${esc(details.customerName || "No name provided")}</div>
          ${
            details.waDisplay
              ? `<div class="muted small">WhatsApp</div>
                 <div class="bold" style="font-size:16px;color:var(--text);">${esc(details.waDisplay)}</div>
                 <div class="row" style="gap:8px;margin-top:4px;">
                   ${
                     details.waDigits
                       ? `<a class="btn btn-sm flex-1" style="background:var(--paid-fg);color:#fff;text-decoration:none;min-height:44px;" href="https://wa.me/${esc(details.waDigits)}" target="_blank" rel="noopener noreferrer">💬 Message on WhatsApp</a>`
                       : ""
                   }
                   <button type="button" class="btn btn-outline btn-sm" id="crrCopyPhoneBtn" style="min-height:44px;">Copy</button>
                 </div>`
              : ""
          }
        </div>

        ${
          details.colors.length > 0
            ? `<div>
                <div class="cr-review-label" style="margin-bottom:6px;">Requested Colors</div>
                <div class="chip-row">${colorChipsHtml}</div>
              </div>`
            : ""
        }

        <div class="cr-review-box white">
          <div class="cr-review-label">Customer Request / Details</div>
          <div style="font-size:15px;line-height:1.45;white-space:pre-wrap;color:var(--text);">${esc(details.description || displayOrderNote(order) || "No additional description provided.")}</div>
        </div>

        <button type="button" class="cr-review-quote" id="crrEditPriceBtn">
          <div>
            <div class="cr-review-label" style="color:var(--teal);">Quote Price</div>
            <div class="bold" style="font-size:17px;">${order.price <= 0 ? "Not quoted yet — tap to set" : money(order.price)}</div>
          </div>
          <span class="bold small">${order.price <= 0 ? "Set ✎" : "Edit ✎"}</span>
        </button>

        <div class="row-between" style="gap:8px;margin-top:4px;">
          <button type="button" class="btn btn-danger btn-sm" id="crrDeleteBtn" ${isPendingSave ? "disabled" : ""}>Delete</button>
          ${
            isPending
              ? `<button type="button" class="btn btn-approve btn-sm flex-1" id="crrApproveBtn" ${isPendingSave ? "disabled" : ""}>Approve → Queue</button>`
              : `<button type="button" class="btn btn-primary btn-sm" id="crrDoneBtn">Done</button>`
          }
        </div>
      </div>
    `;
    modalBackdrop.classList.remove("hidden");

    modalCard.querySelector("#crrCloseBtn")?.addEventListener("click", closeModal);
    modalCard.querySelector("#crrDoneBtn")?.addEventListener("click", closeModal);
    modalCard.querySelector("#crrHeroPhotoBtn")?.addEventListener("click", () => {
      openOrderPhotoOverlay(photoUrl, order.name, details.customerName || displayOrderNote(order));
    });
    modalCard.querySelector("#crrCopyPhoneBtn")?.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(details.waDisplay);
        showToast("Number copied!");
      } catch (_) {
        showToast(details.waDisplay);
      }
    });
    modalCard.querySelector("#crrEditPriceBtn")?.addEventListener("click", () => {
      if (isPendingSave) { showToast("Still saving order…"); return; }
      openModal(
        `<h2>Edit Order Total</h2>
         <p class="muted small">Edit total price for "${esc(order.name)}" (×${order.qty}):</p>
         <input id="editPriceDraft" class="input" type="number" step="0.01" min="0" inputmode="decimal" value="${order.price.toFixed(2)}" />
         <div class="modal-actions">
           <button type="button" class="btn btn-text" id="mCancel">Cancel</button>
           <button type="button" class="btn btn-primary" id="mSave">Save</button>
         </div>`,
        (card) => {
          card.querySelector("#mCancel").onclick = closeModal;
          card.querySelector("#mSave").onclick = () => {
            const p = parseFloat(card.querySelector("#editPriceDraft").value);
            if (Number.isFinite(p) && p >= 0) {
              closeModal();
              updateOrderPrice(order, p);
            }
          };
        }
      );
    });
    modalCard.querySelector("#crrDeleteBtn")?.addEventListener("click", () => {
      if (isPendingSave) { showToast("Still saving order…"); return; }
      openModal(
        `<h2>Delete Active Order?</h2>
         <p class="muted small">Delete active order for "${esc(order.name)}"? This cannot be undone.</p>
         <div class="modal-actions">
           <button type="button" class="btn btn-text" id="mCancel">Cancel</button>
           <button type="button" class="btn btn-danger" id="mDel">Delete</button>
         </div>`,
        (card) => {
          card.querySelector("#mCancel").onclick = closeModal;
          card.querySelector("#mDel").onclick = () => { closeModal(); deleteActiveOrder(order); };
        }
      );
    });
    modalCard.querySelector("#crrApproveBtn")?.addEventListener("click", () => {
      closeModal();
      state.approvedFingerprints.add(approvalFingerprint(order));
      saveApprovedOrders(state.approvedFingerprints);
      if (
        state.orderStatusFilter === "PENDING_REVIEW" &&
        !state.orders.some((ord) => isOrderPendingReview(ord))
      ) {
        state.orderStatusFilter = null;
      }
      showToast(`Approved "${order.name}" → moved to Queued!`);
      render();
    });
  }

  async function compressImageFileForSheet(file) {
    if (!file) throw new Error("No image selected.");

    let bitmap = null;
    let drawable = null;
    let srcW = 0;
    let srcH = 0;

    // Prefer createImageBitmap with EXIF orientation support when available.
    if (typeof createImageBitmap === "function") {
      try {
        bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
        drawable = bitmap;
        srcW = bitmap.width || 1;
        srcH = bitmap.height || 1;
      } catch (_) {
        try {
          bitmap = await createImageBitmap(file);
          drawable = bitmap;
          srcW = bitmap.width || 1;
          srcH = bitmap.height || 1;
        } catch (__) {
          bitmap = null;
        }
      }
    }

    if (!drawable) {
      const dataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ""));
        reader.onerror = () => reject(new Error("Could not read that image."));
        reader.readAsDataURL(file);
      });
      const img = await new Promise((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () =>
          reject(new Error("Could not open that photo format. Try a JPEG/PNG or screenshot."));
        el.src = dataUrl;
      });
      drawable = img;
      srcW = img.naturalWidth || img.width || 1;
      srcH = img.naturalHeight || img.height || 1;
    }

    try {
      const attempts = [
        [480, 0.64],
        [440, 0.56],
        [400, 0.5],
        [360, 0.44],
        [320, 0.38],
        [280, 0.34],
        [240, 0.28],
        [200, 0.26],
        [160, 0.24]
      ];
      const canvas = document.createElement("canvas");
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Canvas is unavailable.");

      let best = "";
      for (const [dim, q] of attempts) {
        const scale = Math.min(1, dim / Math.max(srcW, srcH));
        const w = Math.max(1, Math.round(srcW * scale));
        const h = Math.max(1, Math.round(srcH * scale));
        canvas.width = w;
        canvas.height = h;
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(drawable, 0, 0, w, h);

        const out = canvas.toDataURL("image/jpeg", q);
        best = out;
        if (out.length <= MAX_SHEET_PHOTO_DATA_URL_CHARS) {
          return out;
        }
      }
      if (best && best.length <= 42000) return best;
      throw new Error("Photo is too large to send. Try cropping it or taking a screenshot.");
    } finally {
      if (bitmap && typeof bitmap.close === "function") {
        try { bitmap.close(); } catch (_) {}
      }
    }
  }

  function openCustomRequestModal() {
    const parts = (savedCustomerName || state.orderNote || "").trim().split(/\s+/).filter(Boolean);
    let draft = {
      firstName: parts[0] || "",
      lastName: parts.slice(1).join(" "),
      whatsapp: "",
      description: "",
      colors: new Set(),
      photoDataUrl: "",
      photoBusy: false,
      photoError: "",
      formError: "",
      submitting: false
    };

    const renderCustomModal = () => {
      const selectedColors = Array.from(draft.colors);
      modalCard.innerHTML = `
        <div class="modal-header-row">
          <div>
            <h2 style="margin:0;color:var(--teal);font-size:20px;">Custom Print Request</h2>
            <p class="muted small" style="margin:3px 0 0;">Send us a photo &amp; details for a custom quote</p>
          </div>
          <div class="row" style="gap:6px;flex-shrink:0;">
            <button type="button" class="cr-done-btn hidden" id="crDoneBtn">Done</button>
            <button type="button" class="icon-btn-close" id="crCloseBtn" aria-label="Close custom request">✕</button>
          </div>
        </div>

        <div class="stack-sm" style="margin-top:12px;">
          <div>
            <label class="field-label">Reference Picture (Optional)</label>
            <input type="file" id="crPhotoInput" accept="image/*" class="hidden" />
            ${
              draft.photoDataUrl
                ? `<div class="custom-photo-preview-wrap">
                    <img src="${esc(draft.photoDataUrl)}" alt="Reference preview" class="custom-photo-preview" />
                    <div class="row" style="gap:8px;margin-top:8px;">
                      <button type="button" class="btn btn-outline btn-sm flex-1" id="crChangePhotoBtn" ${draft.photoBusy ? "disabled" : ""}>Change Photo</button>
                      <button type="button" class="btn btn-danger btn-sm" id="crRemovePhotoBtn" ${draft.photoBusy ? "disabled" : ""}>Remove</button>
                    </div>
                  </div>`
                : `<button type="button" class="custom-photo-box" id="crPickPhotoBtn" ${draft.photoBusy ? "disabled" : ""}>
                    <span class="custom-photo-icon" aria-hidden="true">📷</span>
                    <span class="bold" style="font-size:14px;">${draft.photoBusy ? "Preparing photo…" : "Add a Reference Photo"}</span>
                    <span class="muted small">Tap to choose from Photos or Camera</span>
                  </button>`
            }
            ${draft.photoError ? `<div class="field-error">${esc(draft.photoError)}</div>` : ""}
          </div>

          <div class="custom-name-grid">
            <div>
              <label class="field-label" for="crFirstName">First Name *</label>
              <input id="crFirstName" class="input" type="text" autocomplete="given-name" enterkeyhint="next" placeholder="First" value="${esc(draft.firstName)}" />
            </div>
            <div>
              <label class="field-label" for="crLastName">Last Name *</label>
              <input id="crLastName" class="input" type="text" autocomplete="family-name" enterkeyhint="next" placeholder="Last" value="${esc(draft.lastName)}" />
            </div>
          </div>

          <div>
            <label class="field-label" for="crWhatsApp">WhatsApp Number *</label>
            <input id="crWhatsApp" class="input" type="tel" autocomplete="tel" inputmode="tel" enterkeyhint="next" placeholder="+1 555 123 4567" value="${esc(draft.whatsapp)}" />
            <div class="muted small" style="margin-top:3px;">We’ll message you here with your quote</div>
          </div>

          <div>
            <label class="field-label" for="crDesc">Description &amp; Details *</label>
            <textarea id="crDesc" class="input review-textarea" rows="3" placeholder="Size, quantity, link, deadline, or anything else we should know…">${esc(draft.description)}</textarea>
          </div>

          <div>
            <div class="row-between" style="margin-bottom:5px;">
              <label class="field-label" style="margin:0;">Color Options (Optional)</label>
              ${selectedColors.length > 0 ? `<span class="small bold teal">${esc(selectedColors.join(", "))}</span>` : ""}
            </div>
            <div class="chip-row">
              ${FILAMENT_COLORS.map(
                (col) => `
                <button type="button" class="chip ${draft.colors.has(col.label) ? "active" : ""}" data-cr-color="${esc(col.label)}">
                  <span class="swatch-dot" style="background:${col.css};"></span>
                  <span>${esc(col.label)}</span>
                </button>`
              ).join("")}
            </div>
          </div>

          ${draft.formError ? `<div class="field-error" style="font-size:13px;">${esc(draft.formError)}</div>` : ""}

          <div class="modal-actions" style="margin-top:6px;">
            <button type="button" class="btn btn-text" id="crCancelBtn" ${draft.submitting ? "disabled" : ""}>Cancel</button>
            <button type="button" class="btn btn-orange flex-1" id="crSubmitBtn" ${draft.submitting || draft.photoBusy ? "disabled" : ""}>
              ${draft.submitting ? "Sending…" : "Send Request"}
            </button>
          </div>
        </div>
      `;

      const dismissActiveKeyboard = () => {
        const ae = document.activeElement;
        if (ae && (ae.tagName === "INPUT" || ae.tagName === "TEXTAREA")) {
          ae.blur();
        }
      };

      const doneBtn = modalCard.querySelector("#crDoneBtn");
      if (doneBtn) {
        doneBtn.onclick = () => {
          dismissActiveKeyboard();
          doneBtn.classList.add("hidden");
        };
      }

      const bindInputs = () => {
        const fn = modalCard.querySelector("#crFirstName");
        const ln = modalCard.querySelector("#crLastName");
        const wa = modalCard.querySelector("#crWhatsApp");
        const ds = modalCard.querySelector("#crDesc");
        if (fn) fn.oninput = (e) => { draft.firstName = e.target.value; draft.formError = ""; };
        if (ln) ln.oninput = (e) => { draft.lastName = e.target.value; draft.formError = ""; };
        if (wa) wa.oninput = (e) => { draft.whatsapp = e.target.value; draft.formError = ""; };
        if (ds) ds.oninput = (e) => { draft.description = e.target.value; draft.formError = ""; };

        const advanceOnEnter = (el, nextEl) => {
          if (!el || !nextEl) return;
          el.onkeydown = (e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              nextEl.focus();
            }
          };
        };
        advanceOnEnter(fn, ln);
        advanceOnEnter(ln, wa);
        advanceOnEnter(wa, ds);

        [fn, ln, wa, ds].forEach((el) => {
          if (!el) return;
          el.addEventListener("focus", () => {
            if (doneBtn) doneBtn.classList.remove("hidden");
          });
          el.addEventListener("blur", () => {
            setTimeout(() => {
              const cur = document.activeElement;
              const stillInInput =
                cur &&
                modalCard.contains(cur) &&
                (cur.tagName === "INPUT" || cur.tagName === "TEXTAREA");
              if (doneBtn && !stillInInput) doneBtn.classList.add("hidden");
            }, 80);
          });
        });
      };
      bindInputs();

      const closeFn = () => {
        dismissActiveKeyboard();
        closeModal();
      };
      modalCard.querySelector("#crCloseBtn")?.addEventListener("click", closeFn);
      modalCard.querySelector("#crCancelBtn")?.addEventListener("click", closeFn);

      const fileInput = modalCard.querySelector("#crPhotoInput");
      const openPicker = () => {
        dismissActiveKeyboard();
        if (fileInput) {
          suppressNextAutoLock = true;
          fileInput.click();
        }
      };
      modalCard.querySelector("#crPickPhotoBtn")?.addEventListener("click", openPicker);
      modalCard.querySelector("#crChangePhotoBtn")?.addEventListener("click", openPicker);
      modalCard.querySelector("#crRemovePhotoBtn")?.addEventListener("click", () => {
        dismissActiveKeyboard();
        draft.photoDataUrl = "";
        draft.photoError = "";
        renderCustomModal();
      });

      if (fileInput) {
        fileInput.onchange = async () => {
          const file = fileInput.files?.[0];
          fileInput.value = "";
          if (!file) return;
          draft.photoBusy = true;
          draft.photoError = "";
          renderCustomModal();
          try {
            draft.photoDataUrl = await compressImageFileForSheet(file);
          } catch (err) {
            draft.photoError = err?.message || "Could not process that photo.";
          } finally {
            draft.photoBusy = false;
            renderCustomModal();
          }
        };
      }

      modalCard.querySelectorAll("[data-cr-color]").forEach((btn) => {
        btn.onclick = () => {
          dismissActiveKeyboard();
          const col = btn.dataset.crColor;
          if (draft.colors.has(col)) draft.colors.delete(col);
          else draft.colors.add(col);
          renderCustomModal();
        };
      });

      modalCard.querySelector("#crSubmitBtn")?.addEventListener("click", async () => {
        const first = draft.firstName.trim();
        const last = draft.lastName.trim();
        const waRaw = draft.whatsapp.trim();
        const waDigits = waRaw.replace(/\D/g, "");
        const desc = draft.description.trim();

        if (!first || !last) {
          draft.formError = "Please enter both your first and last name.";
          renderCustomModal();
          return;
        }
        const fullName = `${first} ${last}`;
        if (isBlockedTestCustomerName(fullName)) {
          draft.formError = "Please enter a real name before submitting.";
          renderCustomModal();
          return;
        }
        if (waDigits.length < 7) {
          draft.formError = "Please enter a valid WhatsApp number (at least 7 digits).";
          renderCustomModal();
          return;
        }
        if (!desc) {
          draft.formError = "Please describe what you’d like us to print.";
          renderCustomModal();
          return;
        }

        draft.submitting = true;
        draft.formError = "";
        renderCustomModal();

        const noteParts = [
          NEW_ORDER_TAG,
          CUSTOM_REQUEST_TAG,
          fullName,
          `WA: ${waRaw}`
        ];
        if (draft.colors.size > 0) {
          noteParts.push(`Colors: ${Array.from(draft.colors).join(", ")}`);
        }
        noteParts.push(desc);
        const baseNote = noteParts.join(" • ");
        const note = appendEmbeddedOrderPhotoTag(baseNote, draft.photoDataUrl || "");

        try {
          const res = await rpcCall("submitOrderBatch", {
            payload: {
              items: [
                {
                  itemName: "Custom Request",
                  category: "Custom",
                  photoUrl: draft.photoDataUrl || "",
                  unitPrice: 0,
                  cost: 0,
                  qty: 1
                }
              ],
              note,
              status: "Queued",
              adminPassword: ""
            }
          });
          savedCustomerName = fullName;
          persistCustomerName(fullName);
          if (state.appMode === "CUSTOMER_ORDER") {
            state.orderNote = fullName;
          }
          const tag = res?.workOrderTag ? ` (${res.workOrderTag})` : "";
          state.submitBanner = `Custom request${tag} sent! We’ll message ${fullName} on WhatsApp soon.`;
          closeModal();
          showToast("Custom request sent!");
          render();
        } catch (err) {
          draft.submitting = false;
          draft.formError = err?.message || "Could not send request. Please try again.";
          renderCustomModal();
        }
      });
    };

    modalBackdrop.classList.remove("lightbox-mode", "sheet-mode");
    modalCard.classList.remove("lightbox-card", "sheet-card");
    modalCard.classList.add("custom-req-modal");
    inspectedDbRowNumber = null;
    renderCustomModal();
    modalBackdrop.classList.remove("hidden");
  }

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (document.getElementById("orderPhotoOverlay")) {
        closeOrderPhotoOverlay();
        return;
      }
      if (document.getElementById("breakdownPhotoOverlay")) {
        closeBreakdownPhotoOverlay();
        return;
      }
      if (!modalBackdrop.classList.contains("hidden")) {
        closeModal();
      }
    }
  });

  // Tap outside any typing field to dismiss the mobile keyboard
  document.addEventListener("pointerdown", (e) => {
    const ae = document.activeElement;
    if (!ae || (ae.tagName !== "INPUT" && ae.tagName !== "TEXTAREA")) return;
    if (ae.type === "checkbox" || ae.type === "radio" || ae.type === "file") return;
    if (e.target.closest("input, textarea, select, [contenteditable='true'], label")) return;
    if (e.target === modalBackdrop) return;
    ae.blur();
  });

  modalBackdrop.addEventListener("click", (e) => {
    if (e.target === modalBackdrop) {
      const ae = document.activeElement;
      if (ae && (ae.tagName === "INPUT" || ae.tagName === "TEXTAREA")) {
        ae.blur();
        return;
      }
      closeModal();
    }
  });

  // ---------- Sync & Auth ----------

  async function syncCurrentMode(showFeedback = true) {
    if (isFetching) return;
    isFetching = true;
    const wasEmpty = state.items.length === 0;
    let shouldRender = wasEmpty;
    updateSyncFlags();
    try {
      if (state.appMode === "ADMIN_DASHBOARD" && sessionPassword) {
        const beforeSig = dataSignature([state.items, state.orders, state.pastSales, state.categoryOrder]);
        const res = await rpcCall("getAdminData", { password: sessionPassword });
        const snap = normalizeSnapshot(res);
        if (activeMutations === 0) {
          const effectiveOrder = snap.hasCategoryOrderField ? snap.categoryOrder : state.categoryOrder;
          snap.items = sortItemsByCategoryOrder(snap.items, effectiveOrder);
          snap.categoryOrder = effectiveOrder;
          lastServerSnapshot = snap;
          saveAdminCache(snap);
          state.categoryOrder = effectiveOrder;
          state.items = snap.items;
          state.orders = snap.orders;
          state.pastSales = snap.pastSales;
          const afterSig = dataSignature([state.items, state.orders, state.pastSales, state.categoryOrder]);
          if (afterSig !== beforeSig || state.isUpdatingFromCache) shouldRender = true;
        }
        lastSyncMs = Date.now();
        state.lastSyncedLabel = currentTimeLabel();
        if (!shouldRender) {
          const cap = mainContent.querySelector(".sync-caption");
          if (cap) cap.textContent = `Live Google Sheet synced at ${state.lastSyncedLabel}`;
        }
        if (showFeedback) showToast("Synced with Google Sheet");
      } else {
        const beforeSig = dataSignature([state.items, state.categoryOrder]);
        const preloaded = !showFeedback ? await consumeCatalogPreload() : null;
        const res = preloaded || (await rpcCall("getPublicCatalog"));
        const hasCatField = Boolean(res && Object.prototype.hasOwnProperty.call(res, "categoryOrder"));
        const effectiveOrder = hasCatField ? cleanCategoryOrder(res.categoryOrder) : state.categoryOrder;
        if (hasCatField) saveCategoryOrderCache(effectiveOrder);
        const rawItems = Array.isArray(res?.items) ? res.items.map(normalizeItem) : [];
        const items = sortItemsByCategoryOrder(rawItems, effectiveOrder);
        state.categoryOrder = effectiveOrder;
        state.items = items;
        enrichCartWithCatalog(state.cart, items);
        saveCatalogCache(items);
        lastSyncMs = Date.now();
        const afterSig = dataSignature([state.items, state.categoryOrder]);
        if (afterSig !== beforeSig) shouldRender = true;
        if (state.customerViewTab === "TRACKER") {
          await refreshPublicOrders(showFeedback);
        } else if (showFeedback) {
          showToast(`Catalog updated (${items.length} items)`);
        }
      }
    } catch (e) {
      if (showFeedback || state.items.length === 0) {
        showToast(e.message || "Sync failed");
      }
    } finally {
      isFetching = false;
      updateSyncFlags();
      if (shouldRender) render();
    }
  }

  async function refreshPublicOrders(showFeedback = true) {
    if (state.isLoadingPublicOrders) return;
    const hadVisible = getTrackerOrders().length > 0;
    const beforeSig = dataSignature(state.publicOrders);
    const prevStatus = state.publicTrackerStatus;
    let shouldRender = !hadVisible;
    state.isLoadingPublicOrders = true;
    state.publicTrackerError = "";
    if (!hadVisible) render();
    try {
      const res = await rpcCall("getPublicOrders");
      const raw = Array.isArray(res?.orders) ? res.orders : [];
      const nextOrders = raw
        .map((o, i) => normalizeOrder(o, i, "Queued"))
        .filter((o) => o.status !== "Paid");
      state.publicOrders = nextOrders;
      savePublicOrdersCache(nextOrders);
      hasFetchedPublicOrdersLive = true;
      state.publicTrackerStatus = "READY";
      state.publicTrackerError = "";
      state.publicOrdersUpdatedLabel = currentTimeLabel();
      if (dataSignature(nextOrders) !== beforeSig || prevStatus !== "READY") {
        shouldRender = true;
      } else {
        const sub = mainContent.querySelector(".tracker-hero-sub");
        if (sub) sub.textContent = `Live status of pending 3D prints • ${state.publicOrdersUpdatedLabel}`;
      }
      if (showFeedback) showToast(`Print board updated (${state.publicOrders.length} active)`);
    } catch (e) {
      const msg = String(e?.message || "Unable to reach print board");
      const missingAction = /unknown action/i.test(msg);
      if (!hadVisible) {
        state.publicTrackerStatus = missingAction ? "UNAVAILABLE" : "ERROR";
        state.publicTrackerError = msg;
        shouldRender = true;
      }
      if (showFeedback) {
        if (missingAction) {
          showToast("getPublicOrders not live yet — redeploy Apps Script as a New version");
        } else {
          showToast(`Tracker refresh failed: ${msg}`);
        }
      }
    } finally {
      state.isLoadingPublicOrders = false;
      if (shouldRender) render();
    }
  }

  async function unlockAdmin(password) {
    const attempt = String(password ?? "").trim();
    if (!attempt) {
      state.loginError = "Please enter the admin password.";
      render();
      return;
    }
    const attemptHash = await sha256(attempt);
    const savedHash = localStorage.getItem(STORAGE_KEYS.pwdHash);

    // Instant cached unlock when password matches previously verified hash
    if (savedHash && savedHash === attemptHash) {
      sessionPassword = attempt;
      state.loginError = "";
      state.isUnlocking = false;
      const cached = loadAdminCache() || lastServerSnapshot;
      const cachedCount = cached ? cached.orders.length : null;
      if (cached) {
        state.items = cached.items;
        state.orders = cached.orders;
        state.pastSales = cached.pastSales;
      }
      state.isUpdatingFromCache = Boolean(cached);
      state.appMode = "ADMIN_DASHBOARD";
      state.activeTab = "ORDERS";
      render();

      isFetching = true;
      updateSyncFlags();
      try {
        const res = await rpcCall("unlockAdminApp", { password: attempt });
        if (res && res.ok) {
          const fresh = normalizeSnapshot(res.data || {});
          if (state.appMode === "ADMIN_DASHBOARD" && activeMutations === 0) {
            const effectiveOrder = fresh.hasCategoryOrderField ? fresh.categoryOrder : state.categoryOrder;
            fresh.items = sortItemsByCategoryOrder(fresh.items, effectiveOrder);
            fresh.categoryOrder = effectiveOrder;
            lastServerSnapshot = fresh;
            saveAdminCache(fresh);
            state.categoryOrder = effectiveOrder;
            state.items = fresh.items;
            state.orders = fresh.orders;
            state.pastSales = fresh.pastSales;
            state.lastSyncedLabel = currentTimeLabel();
            if (cachedCount !== null && fresh.orders.length !== cachedCount) {
              showToast(`Live sheet synced: ${fresh.orders.length} active (was ${cachedCount} saved)`);
            }
          }
          lastSyncMs = Date.now();
        } else {
          localStorage.removeItem(STORAGE_KEYS.pwdHash);
          lockAdmin(false);
          state.loginError = "Password changed on server. Please sign in again.";
        }
      } catch (_) {
        // Stay usable offline with cached data
      } finally {
        isFetching = false;
        state.isUpdatingFromCache = false;
        updateSyncFlags();
        render();
      }
      return;
    }

    state.loginError = "";
    state.isUnlocking = true;
    isFetching = true;
    updateSyncFlags();
    render();
    try {
      const res = await rpcCall("unlockAdminApp", { password: attempt });
      if (res && res.ok) {
        const snap = normalizeSnapshot(res.data || {});
        const effectiveOrder = snap.hasCategoryOrderField ? snap.categoryOrder : state.categoryOrder;
        snap.items = sortItemsByCategoryOrder(snap.items, effectiveOrder);
        snap.categoryOrder = effectiveOrder;
        sessionPassword = attempt;
        localStorage.setItem(STORAGE_KEYS.pwdHash, attemptHash);
        lastServerSnapshot = snap;
        saveAdminCache(snap);
        state.categoryOrder = effectiveOrder;
        state.items = snap.items;
        state.orders = snap.orders;
        state.pastSales = snap.pastSales;
        state.appMode = "ADMIN_DASHBOARD";
        state.activeTab = "ORDERS";
        state.loginError = "";
        lastSyncMs = Date.now();
        state.lastSyncedLabel = currentTimeLabel();
        showToast("Admin unlocked");
      } else {
        state.loginError = "Incorrect password. Try again.";
      }
    } catch (e) {
      state.loginError = e.message || "Login failed";
    } finally {
      state.isUnlocking = false;
      isFetching = false;
      updateSyncFlags();
      render();
    }
  }

  function lockAdmin(toast = true) {
    sessionPassword = "";
    state.appMode = "ADMIN_LOCK";
    state.orders = [];
    state.pastSales = [];
    state.selectedItem = null;
    state.isUpdatingFromCache = false;
    state.lastSyncedLabel = "";
    state.isSelectionMode = false;
    state.selectedRows = new Set();
    state.loginError = "";
    state.submitBanner = "";
    if (toast) showToast("Admin locked");
    render();
  }

  // ---------- Order Actions ----------

  function updateFloatingCartBarUi() {
    const isAdmin = state.appMode === "ADMIN_DASHBOARD";
    const showOrderView = state.appMode === "CUSTOMER_ORDER" || (isAdmin && state.activeTab === "NEW_ORDER");
    const showFloatingCart =
      showOrderView &&
      state.isGalleryMode &&
      (isAdmin || state.customerViewTab === "GALLERY") &&
      state.cart.length > 0;

    mainContent.classList.toggle("with-floating-cart", showFloatingCart);
    floatingCartBar.classList.toggle("hidden", !showFloatingCart);
    floatingCartBar.classList.toggle("with-nav", isAdmin);

    const units = cartTotalUnits();
    const tabForm = document.getElementById("tabForm");
    if (tabForm) {
      tabForm.textContent = `${isAdmin ? "Order Form" : "Review"}${units > 0 ? ` (${units})` : ""}`;
    }
    if (isAdmin && badgeCart) {
      badgeCart.textContent = units > 99 ? "99+" : units;
      badgeCart.classList.toggle("hidden", units === 0);
    }

    if (showFloatingCart) {
      floatingCartBar.innerHTML = `
        <div>
          <div class="bold" style="font-size:14px;">${units} ${units === 1 ? "item" : "items"} in order</div>
          <div class="small notranslate" translate="no" style="opacity:0.86;">${money(cartTotalAmount())}</div>
        </div>
        <button type="button" class="btn btn-orange btn-sm" id="reviewOrderFloatBtn">Review Order →</button>
      `;
      document.getElementById("reviewOrderFloatBtn").onclick = () => {
        state.isGalleryMode = false;
        state.customerViewTab = "REVIEW";
        render();
      };
    }
  }

  function patchGalleryCardUi(itemName) {
    const grid = mainContent.querySelector(".gallery-grid");
    if (!grid) return false;
    const inCart = state.cart
      .filter((c) => c.itemName === itemName)
      .reduce((sum, c) => sum + c.qty, 0);
    const isFlashing = justAddedItems.has(itemName);
    let patchedAny = false;

    grid.querySelectorAll(".gallery-card").forEach((card) => {
      if (card.dataset.itemName !== itemName) return;
      patchedAny = true;
      const item = card.__item;
      const imgBox = card.querySelector(".gallery-img-box");
      if (imgBox) {
        let badge = imgBox.querySelector(".cart-badge-pill");
        if (inCart > 0) {
          if (!badge) {
            badge = document.createElement("span");
            imgBox.appendChild(badge);
          }
          badge.className = `cart-badge-pill${isFlashing ? " badge-pop" : ""}`;
          badge.textContent = `${inCart} in order`;
        } else if (badge) {
          badge.remove();
        }
      }
      const actions = card.querySelector(".gallery-actions");
      if (actions) {
        const idx = card.dataset.cardIdx ?? "0";
        if (isFlashing) {
          actions.innerHTML = `<button type="button" class="btn btn-sm flex-1 gallery-add-btn added-flash" data-quick-idx="${idx}">✓ Added!</button>`;
        } else if (inCart > 0) {
          actions.innerHTML = `
            <div class="gallery-stepper">
              <button type="button" class="gallery-step-btn" data-gallery-dec="${idx}" aria-label="Remove one ${esc(itemName)}">−</button>
              <span class="gallery-step-count">${inCart} in order</span>
              <button type="button" class="gallery-step-btn plus" data-quick-idx="${idx}" aria-label="Add one more ${esc(itemName)}">+</button>
            </div>`;
        } else {
          actions.innerHTML = `<button type="button" class="btn btn-orange-soft btn-sm flex-1 gallery-add-btn" data-quick-idx="${idx}">+ Add</button>`;
        }
        if (item) {
          actions.querySelectorAll("[data-quick-idx]").forEach((el) => {
            el.onclick = () => quickAddToCart(item);
          });
          actions.querySelectorAll("[data-gallery-dec]").forEach((el) => {
            el.onclick = () => decrementGalleryItem(item);
          });
        }
      }
    });

    updateFloatingCartBarUi();
    return patchedAny;
  }

  function flashAddedFeedback(itemName) {
    justAddedItems.add(itemName);
    const prev = justAddedTimers.get(itemName);
    if (prev) clearTimeout(prev);
    const t = setTimeout(() => {
      justAddedItems.delete(itemName);
      justAddedTimers.delete(itemName);
      if (state.isGalleryMode && !patchGalleryCardUi(itemName)) {
        render();
      }
    }, 1050);
    justAddedTimers.set(itemName, t);
  }

  function quickAddToCart(item) {
    const existing =
      state.cart.find(
        (c) => c.itemName === item.name && Math.abs(c.unitPrice - item.price) < 0.001 && !c.color
      ) ||
      state.cart.find(
        (c) => c.itemName === item.name && Math.abs(c.unitPrice - item.price) < 0.001
      );
    if (existing) {
      existing.qty += 1;
      if (!existing.size && item.size) existing.size = item.size;
      if (!existing.printTime && item.time) existing.printTime = item.time;
    } else {
      state.cart.push({
        itemName: item.name,
        category: item.category,
        photoUrl: item.photoUrl,
        unitPrice: item.price,
        cost: item.cost,
        qty: 1,
        color: "",
        size: item.size || "",
        printTime: item.time || ""
      });
    }
    state.submitBanner = "";
    persistCart(state.cart);
    flashAddedFeedback(item.name);
    showToast(`Added "${item.name}" to order`);
    if (!patchGalleryCardUi(item.name)) {
      render();
    }
  }

  function decrementGalleryItem(item) {
    for (let i = state.cart.length - 1; i >= 0; i--) {
      const c = state.cart[i];
      if (c.itemName === item.name) {
        c.qty -= 1;
        if (c.qty <= 0) state.cart.splice(i, 1);
        persistCart(state.cart);
        if (!patchGalleryCardUi(item.name)) {
          render();
        }
        return;
      }
    }
  }

  function setCartItemColor(idx, colorLabel) {
    const target = state.cart[idx];
    if (!target) return;
    const nextColor =
      !colorLabel || target.color.toLowerCase() === String(colorLabel).toLowerCase()
        ? ""
        : String(colorLabel).trim();
    const mergeIdx = state.cart.findIndex(
      (c, i) =>
        i !== idx &&
        c.itemName === target.itemName &&
        Math.abs(c.unitPrice - target.unitPrice) < 0.001 &&
        String(c.color || "").toLowerCase() === nextColor.toLowerCase()
    );
    if (mergeIdx >= 0) {
      state.cart[mergeIdx].qty += target.qty;
      state.cart.splice(idx, 1);
    } else {
      target.color = nextColor;
    }
    state.expandedCartColorIdx = -1;
    persistCart(state.cart);
    render();
  }

  function chooseItem(item) {
    state.selectedItem = item;
    state.itemSearch = item.name;
    state.isDropdownOpen = false;
    state.priceTier = "SALE";
    state.unitPriceInput = item.price.toFixed(2);
    state.quantity = 1;
    state.submitBanner = "";
    render();
  }

  function addSelectedToCart() {
    if (!state.selectedItem) return;
    const item = state.selectedItem;
    const price = currentUnitPrice();
    const qty = Math.max(1, state.quantity);
    const color = state.filamentColor || "";
    const existing = state.cart.find(
      (c) =>
        c.itemName === item.name &&
        Math.abs(c.unitPrice - price) < 0.001 &&
        String(c.color || "").toLowerCase() === color.toLowerCase()
    );
    if (existing) {
      existing.qty += qty;
      if (!existing.size && item.size) existing.size = item.size;
      if (!existing.printTime && item.time) existing.printTime = item.time;
    } else {
      state.cart.push({
        itemName: item.name,
        category: item.category,
        photoUrl: item.photoUrl,
        unitPrice: price,
        cost: item.cost,
        qty,
        color,
        size: item.size || "",
        printTime: item.time || ""
      });
    }
    state.selectedItem = null;
    state.itemSearch = "";
    state.isDropdownOpen = false;
    state.priceTier = "SALE";
    state.unitPriceInput = "0.00";
    state.quantity = 1;
    state.submitBanner = "";
    persistCart(state.cart);
    showToast(`Added "${item.name}" to order`);
    render();
  }

  function buildShareText(summary) {
    const lines = [];
    lines.push(
      summary.workOrderTag
        ? `Crea3D Order Summary (${summary.workOrderTag})`
        : "Crea3D Order Summary"
    );
    lines.push(`Date: ${summary.dateLabel}`, "");
    summary.items.forEach((it) => {
      const colorBit = it.color ? ` — ${it.color}` : "";
      lines.push(`• ${it.qty}× ${it.itemName}${colorBit} (${money(it.unitPrice)} ea) — ${money(it.unitPrice * it.qty)}`);
    });
    const cleanNote = stripOrderNoteTags(summary.note);
    if (cleanNote) lines.push("", `Note: ${cleanNote}`);
    lines.push("", `Total: ${money(summary.totalAmount)}`, "", "Thank you for ordering with Crea3D!");
    return lines.join("\n");
  }

  async function shareOrderSummary(summary) {
    const text = buildShareText(summary);
    suppressNextAutoLock = true;
    try {
      if (navigator.share) {
        await navigator.share({ title: "Crea3D Order Summary", text });
      } else if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        showToast("Order summary copied to clipboard!");
      } else {
        showToast("Select and copy the summary from confirmation.");
      }
    } catch (_) {
      // User cancelled share sheet
    } finally {
      setTimeout(() => { suppressNextAutoLock = false; }, 500);
    }
  }

  function requestSubmitOrder() {
    const trimmed = state.orderNote.trim();
    if (!trimmed || isBlockedTestCustomerName(trimmed)) {
      const msg = !trimmed
        ? "Please enter your name before submitting."
        : "Please enter a real customer name before submitting.";
      state.orderNoteError = msg;
      state.isGalleryMode = false;
      showToast(msg);
      render();
      const inputEl = document.getElementById("orderNoteInput");
      if (inputEl) inputEl.focus();
      return;
    }
    if (state.appMode === "ADMIN_DASHBOARD" && state.cart.length > 0 && state.selectedItem) {
      openModal(
        `<h2>Include selected item?</h2>
         <p class="muted small">Include "${esc(state.selectedItem.name)}" (${state.quantity}×) along with the ${cartTotalUnits()} item(s) already in your order?</p>
         <div class="modal-actions">
           <button type="button" class="btn btn-text" id="mCartOnly">Cart Only</button>
           <button type="button" class="btn btn-primary" id="mInclude">Include &amp; Submit</button>
         </div>`,
        (card) => {
          card.querySelector("#mCartOnly").onclick = () => {
            closeModal();
            performSubmitOrder(false);
          };
          card.querySelector("#mInclude").onclick = () => {
            closeModal();
            performSubmitOrder(true);
          };
        }
      );
      return;
    }
    performSubmitOrder(true);
  }

  function performSubmitOrder(includeSelected) {
    const isAdminNow = state.appMode === "ADMIN_DASHBOARD";
    const toSend = state.cart.map((c) => ({ ...c }));
    if (isAdminNow && includeSelected && state.selectedItem) {
      const sel = state.selectedItem;
      const obj = {
        itemName: sel.name,
        category: sel.category,
        photoUrl: sel.photoUrl,
        unitPrice: currentUnitPrice(),
        cost: sel.cost,
        qty: Math.max(1, state.quantity)
      };
      const ex = toSend.find(
        (c) =>
          c.itemName === obj.itemName &&
          Math.abs(c.unitPrice - obj.unitPrice) < 0.001 &&
          String(c.color || "").toLowerCase() === String(obj.color || "").toLowerCase()
      );
      if (ex) ex.qty += obj.qty;
      else toSend.push(obj);
    }
    if (toSend.length === 0) {
      showToast("Please add at least one item first.");
      return;
    }

    const rawNote = state.orderNote.trim();
    if (!rawNote || isBlockedTestCustomerName(rawNote)) {
      const msg = !rawNote
        ? "Please enter your name before submitting."
        : "Please enter a real customer name before submitting.";
      state.orderNoteError = msg;
      state.isGalleryMode = false;
      showToast(msg);
      render();
      const inputEl = document.getElementById("orderNoteInput");
      if (inputEl) inputEl.focus();
      return;
    }
    const extraNote = state.orderOptionalNote.trim();
    const chosenColor = state.filamentColor || "";
    const noteParts = [rawNote];
    const combinedLower = `${rawNote} ${extraNote}`.toLowerCase();
    const coloredItems = toSend.filter((c) => c.color && c.color.trim());
    if (coloredItems.length > 0) {
      if (toSend.length === 1) {
        const sc = coloredItems[0].color.trim();
        if (!combinedLower.includes(sc.toLowerCase())) noteParts.push(`Color: ${sc}`);
      } else {
        noteParts.push(
          `Colors: ${coloredItems.map((c) => `${c.qty}× ${c.itemName} (${c.color.trim()})`).join(", ")}`
        );
      }
    } else if (chosenColor && !combinedLower.includes(chosenColor.toLowerCase())) {
      noteParts.push(`Color: ${chosenColor}`);
    }
    if (extraNote) {
      noteParts.push(extraNote);
    }
    const baseNote = noteParts.join(" • ");

    const wasAdmin = isAdminNow;
    const note =
      wasAdmin || baseNote.toUpperCase().includes(NEW_ORDER_TAG)
        ? baseNote
        : `${NEW_ORDER_TAG} ${baseNote}`;
    const adminPwd = wasAdmin ? sessionPassword : "";
    const countSummary = toSend.length > 1 ? `${toSend.length} items` : `"${toSend[0].itemName}"`;
    const today = todayLabel();
    const subId = seqCounter++;
    const totalAmount = toSend.reduce((s, c) => s + c.unitPrice * c.qty, 0);

    const optimisticRows = wasAdmin
      ? toSend.map((c) => ({
          rowNumber: tempIdCounter--,
          name: c.itemName,
          category: c.category,
          photoUrl: c.photoUrl,
          qty: c.qty,
          price: c.unitPrice * c.qty,
          profit: c.unitPrice * c.qty - c.cost * c.qty,
          status: "Queued",
          date: today,
          paidDate: "",
          note
        }))
      : [];
    const tempIds = new Set(optimisticRows.map((o) => o.rowNumber));
    const initialBanner = `Order sent! Saving ${countSummary} to Google Sheet…`;

    if (optimisticRows.length > 0) {
      state.orders = [...optimisticRows, ...state.orders];
    }
    state.cart = [];
    state.expandedCartColorIdx = -1;
    state.orderNote = wasAdmin ? "" : rawNote;
    state.orderOptionalNote = "";
    state.orderNoteError = "";
    state.filamentColor = null;
    state.selectedItem = null;
    state.itemSearch = "";
    state.unitPriceInput = "0.00";
    state.quantity = 1;
    state.priceTier = "SALE";
    persistCart([]);
    if (!wasAdmin) {
      savedCustomerName = rawNote;
      persistCustomerName(rawNote);
    }
    state.submitBanner = initialBanner;
    state.lastSummary = {
      submissionId: subId,
      workOrderTag: "",
      items: toSend,
      note,
      totalAmount,
      dateLabel: today
    };

    pendingSubmissions++;
    activeMutations++;
    updateSyncFlags();
    showToast("Order submitted!");
    render();

    queueMutation(async () => {
      try {
        const res = await rpcCall("submitOrderBatch", {
          payload: { items: toSend, note, status: "Queued", adminPassword: adminPwd }
        });
        pendingSubmissions = Math.max(0, pendingSubmissions - 1);
        activeMutations = Math.max(0, activeMutations - 1);
        const tag = res?.workOrderTag ? ` (${res.workOrderTag})` : "";
        const serverSnap = res && Array.isArray(res.orders) ? normalizeSnapshot(res) : null;
        if (serverSnap) {
          lastServerSnapshot = serverSnap;
          saveAdminCache(serverSnap);
          if (state.appMode === "ADMIN_DASHBOARD") {
            if (activeMutations === 0) {
              state.items = serverSnap.items;
              state.orders = serverSnap.orders;
              state.pastSales = serverSnap.pastSales;
              lastSyncMs = Date.now();
            } else {
              const otherPending = state.orders.filter(
                (o) => o.rowNumber < 0 && !tempIds.has(o.rowNumber)
              );
              state.orders = [...otherPending, ...serverSnap.orders];
            }
          }
        }
        if (state.submitBanner === initialBanner) {
          state.submitBanner =
            wasAdmin && serverSnap
              ? `Work Order${tag} saved: ${countSummary}! Active orders: ${serverSnap.orders.length}.`
              : `Thank you! Your order${tag} (${countSummary}) is saved.`;
        }
        if (state.lastSummary?.submissionId === subId) {
          state.lastSummary.workOrderTag = res?.workOrderTag || "";
        }
      } catch (e) {
        pendingSubmissions = Math.max(0, pendingSubmissions - 1);
        activeMutations = Math.max(0, activeMutations - 1);
        state.orders = state.orders.filter((o) => !tempIds.has(o.rowNumber));
        if (state.cart.length === 0 && !state.selectedItem) {
          state.cart = toSend;
          state.orderNote = rawNote;
          state.orderOptionalNote = extraNote;
          state.filamentColor = chosenColor || null;
          persistCart(state.cart);
        }
        if (state.submitBanner === initialBanner) state.submitBanner = "";
        if (state.lastSummary?.submissionId === subId) state.lastSummary = null;
        showToast(`Submit failed: ${e.message} — restored.`);
      } finally {
        updateSyncFlags();
        render();
      }
    });
  }

  // ---------- Admin Order Mutations (Instant Optimistic) ----------

  function handleStepTap(order, targetStatus) {
    if (order.status === targetStatus) return;
    const now = performance.now();
    if (now - lastStatusTapMs < 600) return; // Anti-double-tap guard
    lastStatusTapMs = now;
    if (order.rowNumber < 0) {
      showToast("Still saving order to Google Sheet…");
      return;
    }
    if (targetStatus === "Paid") {
      openModal(
        `<h2>Mark as Paid?</h2>
         <p class="muted small">Mark "${esc(order.name)}" (${money(order.price)}) as Paid and move it to Past Sales?</p>
         <div class="modal-actions">
           <button type="button" class="btn btn-text" id="mCancel">Cancel</button>
           <button type="button" class="btn btn-paid" id="mConfirm">Mark Paid</button>
         </div>`,
        (card) => {
          card.querySelector("#mCancel").onclick = closeModal;
          card.querySelector("#mConfirm").onclick = () => {
            closeModal();
            updateOrderStatus(order, "Paid");
          };
        }
      );
      return;
    }
    updateOrderStatus(order, targetStatus);
  }

  function updateOrderStatus(order, newStatus) {
    if (!sessionPassword || order.rowNumber < 0) return;
    if (newStatus !== "Queued" && isOrderPendingReview(order)) {
      state.approvedFingerprints.add(approvalFingerprint(order));
      saveApprovedOrders(state.approvedFingerprints);
    }
    const pwd = sessionPassword;

    if (newStatus === "Paid") {
      const tempPaidId = tempIdCounter--;
      const paidEntry = { ...order, rowNumber: tempPaidId, status: "Paid", paidDate: todayLabel() };
      state.orders = state.orders.filter((o) => o.rowNumber !== order.rowNumber);
      state.pastSales = [paidEntry, ...state.pastSales];
      activeMutations++;
      updateSyncFlags();
      saveAdminCache({ items: state.items, orders: state.orders, pastSales: state.pastSales });
      showToast("Marked Paid → Moved to Past Sales!");
      render();

      queueMutation(async () => {
        try {
          const row = resolveRowNumber(order, lastServerSnapshot?.orders);
          let res = await rpcCall("updateOrderStatus", { password: pwd, rowNumber: row, newStatus: "Paid" });
          if (!res || (!res.orders && !res.pastSales)) {
            res = await rpcCall("getAdminData", { password: pwd });
          }
          const snap = normalizeSnapshot(res);
          lastServerSnapshot = snap;
          saveAdminCache(snap);
          activeMutations = Math.max(0, activeMutations - 1);
          if (activeMutations === 0 && state.appMode === "ADMIN_DASHBOARD") {
            state.items = snap.items;
            state.orders = snap.orders;
            state.pastSales = snap.pastSales;
            lastSyncMs = Date.now();
          }
        } catch (e) {
          activeMutations = Math.max(0, activeMutations - 1);
          state.pastSales = state.pastSales.filter((p) => p.rowNumber !== tempPaidId);
          if (!state.orders.some((o) => o.rowNumber === order.rowNumber)) {
            state.orders = [order, ...state.orders];
          }
          saveAdminCache({ items: state.items, orders: state.orders, pastSales: state.pastSales });
          showToast(`Failed to mark Paid: ${e.message} — restored.`);
        } finally {
          updateSyncFlags();
          render();
        }
      });
      return;
    }

    const prevStatus = order.status;
    state.orders = state.orders.map((o) =>
      o.rowNumber === order.rowNumber ? { ...o, status: newStatus } : o
    );
    activeMutations++;
    updateSyncFlags();
    saveAdminCache({ items: state.items, orders: state.orders, pastSales: state.pastSales });
    showToast(`Updated → ${newStatus}`);
    render();

    queueMutation(async () => {
      try {
        const row = resolveRowNumber(order, lastServerSnapshot?.orders);
        const res = await rpcCall("updateOrderStatus", { password: pwd, rowNumber: row, newStatus });
        if (res && (res.orders || res.pastSales)) {
          const snap = normalizeSnapshot(res);
          lastServerSnapshot = snap;
          saveAdminCache(snap);
          activeMutations = Math.max(0, activeMutations - 1);
          if (activeMutations === 0 && state.appMode === "ADMIN_DASHBOARD") {
            state.items = snap.items;
            state.orders = snap.orders;
            state.pastSales = snap.pastSales;
          }
        } else {
          activeMutations = Math.max(0, activeMutations - 1);
        }
      } catch (e) {
        activeMutations = Math.max(0, activeMutations - 1);
        state.orders = state.orders.map((o) =>
          o.rowNumber === order.rowNumber ? { ...o, status: prevStatus } : o
        );
        saveAdminCache({ items: state.items, orders: state.orders, pastSales: state.pastSales });
        showToast(`Status update failed: ${e.message}`);
      } finally {
        updateSyncFlags();
        render();
      }
    });
  }

  async function replaceOrderWithNewPrice(pwd, original, newTotalPrice, origTotalCost) {
    const safeQty = Math.max(1, Number(original.qty || 1));
    let beforeSnap = lastServerSnapshot;
    if (!beforeSnap || !Array.isArray(beforeSnap.orders)) {
      beforeSnap = normalizeSnapshot(await rpcCall("getAdminData", { password: pwd }));
    }
    const beforeRows = new Set(beforeSnap.orders.map((o) => o.rowNumber));
    const oldTarget = beforeSnap.orders.find((o) => ordersMatchFingerprint(o, original)) || original;

    const createRes = await rpcCall("submitOrderBatch", {
      payload: {
        items: [
          {
            itemName: original.name,
            category: original.category || "",
            photoUrl: original.photoUrl || "",
            unitPrice: newTotalPrice / safeQty,
            cost: origTotalCost / safeQty,
            qty: safeQty
          }
        ],
        note: original.note || "",
        status: "Queued",
        adminPassword: pwd
      }
    });

    const afterCreate = createRes && Array.isArray(createRes.orders)
      ? normalizeSnapshot(createRes)
      : normalizeSnapshot(await rpcCall("getAdminData", { password: pwd }));

    const candidates = afterCreate.orders.filter(
      (o) =>
        !beforeRows.has(o.rowNumber) &&
        o.name.toLowerCase() === original.name.toLowerCase() &&
        o.qty === safeQty &&
        Math.abs(o.price - newTotalPrice) < 0.05
    );
    const cleanOrigNote = displayOrderNote(original).toLowerCase();
    const createdRow =
      candidates.find((o) => cleanOrigNote && String(o.note || "").toLowerCase().includes(cleanOrigNote)) ||
      candidates.reduce((best, cur) => (!best || cur.rowNumber > best.rowNumber ? cur : best), null);

    if (!createdRow) {
      throw new Error("Could not verify updated order row — original kept unchanged.");
    }

    let afterStatus = afterCreate;
    if (original.status && original.status !== "Queued") {
      const statusRes = await rpcCall("updateOrderStatus", {
        password: pwd,
        rowNumber: createdRow.rowNumber,
        newStatus: original.status
      });
      if (statusRes && (Array.isArray(statusRes.orders) || Array.isArray(statusRes.pastSales))) {
        afterStatus = normalizeSnapshot(statusRes);
      } else {
        afterStatus = {
          ...afterCreate,
          orders: afterCreate.orders.map((o) =>
            o.rowNumber === createdRow.rowNumber ? { ...o, status: original.status } : o
          )
        };
      }
    }
    lastServerSnapshot = afterStatus;

    // Delete old row ONLY after replacement row is safely created and status restored
    const finalSnap = await deleteOrderWithShiftRetry(pwd, oldTarget);
    return {
      snap: finalSnap,
      newFp: approvalFingerprint({ ...createdRow, status: original.status })
    };
  }

  function updateOrderPrice(order, newPrice) {
    if (!sessionPassword || order.rowNumber < 0) return;
    if (Math.abs(newPrice - order.price) < 0.005) return;
    const pwd = sessionPassword;
    const estCost = Math.max(0, order.price - order.profit);
    const oldPrice = order.price;
    const oldProfit = order.profit;
    const wasApproved = state.approvedFingerprints.has(approvalFingerprint(order));

    state.orders = state.orders.map((o) =>
      o.rowNumber === order.rowNumber
        ? { ...o, price: newPrice, profit: newPrice - estCost }
        : o
    );
    activeMutations++;
    updateSyncFlags();
    saveAdminCache({ items: state.items, orders: state.orders, pastSales: state.pastSales });
    showToast(`Updating price → ${money(newPrice)}…`);
    render();

    queueMutation(async () => {
      try {
        const row = resolveRowNumber(order, lastServerSnapshot?.orders);
        let replaced = null;
        try {
          await rpcCall("updateOrderPrice", {
            password: pwd,
            rowNumber: row,
            expectedName: order.name,
            newTotalPrice: newPrice
          });
        } catch (err) {
          const msg = String(err?.message || "").toLowerCase();
          if (!msg.includes("unknown action")) throw err;
          replaced = await replaceOrderWithNewPrice(pwd, order, newPrice, estCost);
        }
        activeMutations = Math.max(0, activeMutations - 1);
        if (replaced && replaced.snap) {
          lastServerSnapshot = replaced.snap;
          saveAdminCache(replaced.snap);
          if (wasApproved && replaced.newFp) {
            state.approvedFingerprints.add(replaced.newFp);
            saveApprovedOrders(state.approvedFingerprints);
          }
          if (activeMutations === 0 && state.appMode === "ADMIN_DASHBOARD") {
            state.items = replaced.snap.items;
            state.orders = replaced.snap.orders;
            state.pastSales = replaced.snap.pastSales;
            state.selectedRows.delete(order.rowNumber);
            state.lastSyncedLabel = currentTimeLabel();
          }
        }
        showToast(`Price updated → ${money(newPrice)}`);
      } catch (e) {
        activeMutations = Math.max(0, activeMutations - 1);
        state.orders = state.orders.map((o) =>
          o.rowNumber === order.rowNumber ? { ...o, price: oldPrice, profit: oldProfit } : o
        );
        saveAdminCache({ items: state.items, orders: state.orders, pastSales: state.pastSales });
        showToast(`Price update failed: ${e.message}`);
      } finally {
        updateSyncFlags();
        render();
      }
    });
  }

  function deleteActiveOrder(order) {
    if (!sessionPassword || order.rowNumber < 0) return;
    const pwd = sessionPassword;
    state.orders = state.orders.filter((o) => o.rowNumber !== order.rowNumber);
    activeMutations++;
    updateSyncFlags();
    showToast(`Deleting "${order.name}"…`);
    render();

    queueMutation(async () => {
      try {
        const snap = await deleteOrderWithShiftRetry(pwd, order);
        activeMutations = Math.max(0, activeMutations - 1);
        if (activeMutations === 0 && state.appMode === "ADMIN_DASHBOARD") {
          state.items = snap.items;
          state.orders = snap.orders;
          state.pastSales = snap.pastSales;
          state.lastSyncedLabel = currentTimeLabel();
        }
        showToast("Order deleted");
      } catch (e) {
        activeMutations = Math.max(0, activeMutations - 1);
        if (!state.orders.some((o) => o.rowNumber === order.rowNumber)) {
          state.orders = [order, ...state.orders];
        }
        saveAdminCache({ items: state.items, orders: state.orders, pastSales: state.pastSales });
        showToast(`Delete failed: ${e.message} — restored.`);
      } finally {
        updateSyncFlags();
        render();
      }
    });
  }

  function deleteActiveOrders(ordersList) {
    if (!sessionPassword) return;
    const pwd = sessionPassword;
    const seen = new Set();
    const targets = ordersList
      .filter((o) => {
        if (!o || o.rowNumber < 0 || seen.has(o.rowNumber)) return false;
        seen.add(o.rowNumber);
        return true;
      })
      .sort((a, b) => b.rowNumber - a.rowNumber);
    if (targets.length === 0) {
      showToast("No saved orders selected to delete.");
      return;
    }

    const targetIds = new Set(targets.map((o) => o.rowNumber));
    state.orders = state.orders.filter((o) => !targetIds.has(o.rowNumber));
    state.selectedRows = new Set();
    state.isSelectionMode = false;
    activeMutations++;
    updateSyncFlags();
    const countLabel = targets.length === 1 ? "1 order" : `${targets.length} orders`;
    showToast(`Deleting ${countLabel}…`);
    render();

    queueMutation(async () => {
      const failed = [];
      let lastSnap = null;
      try {
        for (const target of targets) {
          try {
            lastSnap = await deleteOrderWithShiftRetry(pwd, target);
          } catch (_) {
            failed.push(target);
          }
        }
      } finally {
        activeMutations = Math.max(0, activeMutations - 1);
        if (failed.length === 0 && lastSnap) {
          if (activeMutations === 0 && state.appMode === "ADMIN_DASHBOARD") {
            state.items = lastSnap.items;
            state.orders = lastSnap.orders;
            state.pastSales = lastSnap.pastSales;
            state.lastSyncedLabel = currentTimeLabel();
          }
          showToast(`Deleted ${countLabel} from Google Sheet`);
        } else {
          const baseOrders = lastSnap ? lastSnap.orders : state.orders;
          const restore = failed.filter((f) => !baseOrders.some((o) => o.rowNumber === f.rowNumber));
          state.orders = [...restore, ...baseOrders];
          if (lastSnap) {
            state.items = lastSnap.items;
            state.pastSales = lastSnap.pastSales;
          }
          saveAdminCache({ items: state.items, orders: state.orders, pastSales: state.pastSales });
          showToast(`Deleted ${targets.length - failed.length} of ${targets.length}; ${failed.length} restored.`);
        }
        updateSyncFlags();
        render();
      }
    });
  }

  function reopenPastSale(sale) {
    if (!sessionPassword || sale.rowNumber < 0) return;
    const pwd = sessionPassword;
    const tempId = tempIdCounter--;
    const reopened = { ...sale, rowNumber: tempId, status: "Queued", paidDate: "" };
    state.pastSales = state.pastSales.filter((p) => p.rowNumber !== sale.rowNumber);
    state.orders = [reopened, ...state.orders];
    activeMutations++;
    updateSyncFlags();
    saveAdminCache({ items: state.items, orders: state.orders, pastSales: state.pastSales });
    showToast("Moved back to Active Orders");
    render();

    queueMutation(async () => {
      try {
        const row = resolveRowNumber(sale, lastServerSnapshot?.pastSales);
        const res = await rpcCall("reopenPastSale", {
          password: pwd,
          rowNumber: row,
          expectedName: sale.name
        });
        const snap = normalizeSnapshot(res);
        lastServerSnapshot = snap;
        saveAdminCache(snap);
        activeMutations = Math.max(0, activeMutations - 1);
        if (activeMutations === 0 && state.appMode === "ADMIN_DASHBOARD") {
          state.items = snap.items;
          state.orders = snap.orders;
          state.pastSales = snap.pastSales;
        }
      } catch (e) {
        activeMutations = Math.max(0, activeMutations - 1);
        state.orders = state.orders.filter((o) => o.rowNumber !== tempId);
        if (!state.pastSales.some((p) => p.rowNumber === sale.rowNumber)) {
          state.pastSales = [sale, ...state.pastSales];
        }
        saveAdminCache({ items: state.items, orders: state.orders, pastSales: state.pastSales });
        showToast(`Could not reopen sale: ${e.message}`);
      } finally {
        updateSyncFlags();
        render();
      }
    });
  }

  function deletePastSale(sale) {
    if (!sessionPassword || sale.rowNumber < 0) return;
    const pwd = sessionPassword;
    state.pastSales = state.pastSales.filter((p) => p.rowNumber !== sale.rowNumber);
    activeMutations++;
    updateSyncFlags();
    saveAdminCache({ items: state.items, orders: state.orders, pastSales: state.pastSales });
    showToast("Past sale deleted");
    render();

    queueMutation(async () => {
      try {
        const row = resolveRowNumber(sale, lastServerSnapshot?.pastSales);
        const res = await rpcCall("deletePastSaleRow", {
          password: pwd,
          rowNumber: row,
          expectedName: sale.name
        });
        const snap = normalizeSnapshot(res);
        lastServerSnapshot = snap;
        saveAdminCache(snap);
        activeMutations = Math.max(0, activeMutations - 1);
        if (activeMutations === 0 && state.appMode === "ADMIN_DASHBOARD") {
          state.items = snap.items;
          state.orders = snap.orders;
          state.pastSales = snap.pastSales;
        }
      } catch (e) {
        activeMutations = Math.max(0, activeMutations - 1);
        if (!state.pastSales.some((p) => p.rowNumber === sale.rowNumber)) {
          state.pastSales = [sale, ...state.pastSales];
        }
        saveAdminCache({ items: state.items, orders: state.orders, pastSales: state.pastSales });
        showToast(`Delete failed: ${e.message} — restored.`);
      } finally {
        updateSyncFlags();
        render();
      }
    });
  }

  function resizeImageToDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error("Could not read photo."));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error("Invalid image file."));
        img.onload = () => {
          const maxDim = 900;
          let { width: w, height: h } = img;
          if (w > maxDim || h > maxDim) {
            const scale = maxDim / Math.max(w, h);
            w = Math.max(1, Math.round(w * scale));
            h = Math.max(1, Math.round(h * scale));
          }
          const canvas = document.createElement("canvas");
          canvas.width = w;
          canvas.height = h;
          canvas.getContext("2d").drawImage(img, 0, 0, w, h);
          resolve(canvas.toDataURL("image/jpeg", 0.82));
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  photoFileInput.addEventListener("change", async () => {
    suppressNextAutoLock = false;
    const file = photoFileInput.files?.[0];
    photoFileInput.value = "";
    const target = uploadTargetItem;
    uploadTargetItem = null;
    if (!file || !target || !sessionPassword) return;

    isFetching = true;
    uploadingPhotoRowNumber = target.rowNumber;
    updateSyncFlags();
    if (inspectedDbRowNumber === target.rowNumber) openItemBreakdownSheet(target);
    showToast(`Uploading photo for ${target.name}…`);
    try {
      const base64DataUrl = await resizeImageToDataUrl(file);
      const res = await queueMutation(() =>
        rpcCall("uploadItemPhoto", {
          password: sessionPassword,
          rowNumber: target.rowNumber,
          itemName: target.name,
          itemCategory: target.category,
          base64DataUrl
        })
      );
      const snap = normalizeSnapshot(res);
      lastServerSnapshot = snap;
      saveAdminCache(snap);
      if (activeMutations === 0 && state.appMode === "ADMIN_DASHBOARD") {
        state.items = snap.items;
        state.orders = snap.orders;
        state.pastSales = snap.pastSales;
      }
      showToast(`Saved photo for ${target.name}!`);
    } catch (e) {
      showToast(`Photo upload error: ${e.message}`);
    } finally {
      isFetching = false;
      uploadingPhotoRowNumber = null;
      updateSyncFlags();
      render();
      if (inspectedDbRowNumber === target.rowNumber) {
        const refreshed = state.items.find((it) => it.rowNumber === target.rowNumber);
        if (refreshed) openItemBreakdownSheet(refreshed);
      }
    }
  });

  // ---------- Rendering Helpers ----------

  function thumbHtml(photoUrl, category, alt, small = false) {
    const src = safeUrl(photoUrl, 200);
    const cls = small ? "thumb sm" : "thumb";
    if (src) {
      return `<div class="${cls}"><img src="${esc(src)}" alt="${esc(alt)}" loading="lazy" decoding="async" /></div>`;
    }
    return `<div class="${cls}">${categoryEmoji(category)}</div>`;
  }

  function renderOrderTrackerHtml() {
    const activeSource = getTrackerOrders();
    const isPreview = isTrackerUsingAdminPreview();
    const stages = ["Queued", "Printing", "Complete", "Delivered"];
    const shortLabels = { Queued: "Queued", Printing: "Printing", Complete: "Ready", Delivered: "Delivered" };
    const flightTags = { Queued: "WAITING", Printing: "PRINTING", Complete: "READY", Delivered: "DELIVERED" };
    const priority = { Printing: 0, Complete: 1, Queued: 2, Delivered: 3, Paid: 4 };
    const colorMap = {
      Queued: "#475569",
      Printing: "#D97706",
      Complete: "#2563EB",
      Delivered: "#7C3AED"
    };
    const bgMap = {
      Queued: "#F1F5F9",
      Printing: "#FEF3C7",
      Complete: "#DBEAFE",
      Delivered: "#EDE9FE"
    };

    const counts = {
      Queued: activeSource.filter((o) => o.status === "Queued").length,
      Printing: activeSource.filter((o) => o.status === "Printing").length,
      Complete: activeSource.filter((o) => o.status === "Complete").length,
      Delivered: activeSource.filter((o) => o.status === "Delivered").length
    };

    const q = state.trackerSearch.trim().toLowerCase();
    const filtered = activeSource
      .filter((o) => {
        const sOk = !state.trackerStatusFilter || o.status === state.trackerStatusFilter;
        const req = extractPublicRequesterName(o).toLowerCase();
        const qOk =
          !q ||
          o.name.toLowerCase().includes(q) ||
          req.includes(q) ||
          (o.category || "").toLowerCase().includes(q);
        return sOk && qOk;
      })
      .sort((a, b) => (priority[a.status] ?? 9) - (priority[b.status] ?? 9) || b.rowNumber - a.rowNumber);

    const showUnavailable = !isPreview && state.publicTrackerStatus === "UNAVAILABLE" && activeSource.length === 0;
    const showError = !isPreview && state.publicTrackerStatus === "ERROR" && activeSource.length === 0;
    const showLoading = state.isLoadingPublicOrders && activeSource.length === 0 && !showUnavailable;

    const cubeSvg = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2 3 7v10l9 5 9-5V7l-9-5Z"/><path d="m3 7 9 5 9-5"/><path d="M12 12v10"/></svg>`;
    const stageSvg = {
      Queued: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>`,
      Printing: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9V3h12v6"/><rect x="3" y="9" width="18" height="8" rx="2"/><path d="M6 15h12v6H6z"/></svg>`,
      Complete: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5M12 22V12"/></svg>`,
      Delivered: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="1" y="5" width="14" height="11" rx="2"/><path d="M15 8h4l4 4v4h-8z"/><circle cx="6" cy="18" r="2"/><circle cx="18" cy="18" r="2"/></svg>`
    };

    const heroHtml = `
      <div class="tracker-hero">
        <div class="tracker-hero-layers" aria-hidden="true">
          <svg viewBox="0 0 140 120" fill="none">
            <rect x="34" y="-12" width="110" height="72" rx="16" stroke="rgba(255,255,255,0.10)" stroke-width="1.5" />
            <rect x="48" y="4" width="96" height="62" rx="15" stroke="rgba(255,255,255,0.13)" stroke-width="1.5" />
            <rect x="62" y="20" width="82" height="52" rx="14" stroke="rgba(255,255,255,0.16)" stroke-width="1.5" />
          </svg>
        </div>
        <div class="tracker-hero-top">
          <div style="flex:1;min-width:0;">
            <div class="tracker-live-row">
              <span class="tracker-live-dot ${isPreview ? "preview" : ""}"></span>
              <span class="tracker-live-label">${isPreview ? "ADMIN PREVIEW" : "LIVE PRINT QUEUE"}</span>
            </div>
            <div class="tracker-hero-title">Live Print Board</div>
            <div class="tracker-hero-sub">Live status of pending 3D prints${state.publicOrdersUpdatedLabel && !isPreview ? ` • ${esc(state.publicOrdersUpdatedLabel)}` : ""}</div>
          </div>
          <div class="tracker-hero-plane" aria-hidden="true">${cubeSvg}</div>
        </div>
        <div class="tracker-stat-grid">
          <div class="tracker-stat"><div class="tracker-stat-num queued">${counts.Queued}</div><div class="tracker-stat-lbl">QUEUED</div></div>
          <div class="tracker-stat"><div class="tracker-stat-num printing">${counts.Printing}</div><div class="tracker-stat-lbl">PRINTING</div></div>
          <div class="tracker-stat"><div class="tracker-stat-num ready">${counts.Complete}</div><div class="tracker-stat-lbl">READY</div></div>
          <div class="tracker-stat"><div class="tracker-stat-num deliv">${counts.Delivered}</div><div class="tracker-stat-lbl">DELIV.</div></div>
        </div>
      </div>
    `;

    const previewBanner = isPreview
      ? `<div class="tracker-preview-banner">Admin preview — add <strong>getPublicOrders</strong> to your Google Apps Script so all customers see this live board.</div>`
      : "";

    let bodyHtml = "";
    if (showLoading) {
      bodyHtml = `<div class="card tracker-state-card"><div class="spinner"></div><div class="muted" style="font-weight:600;">Loading live print queue…</div></div>`;
    } else if (showUnavailable || showError) {
      bodyHtml = `
        <div class="card tracker-state-card">
          <div class="tracker-state-icon">${showError ? "☁" : cubeSvg}</div>
          <div style="font-size:16px;font-weight:800;color:var(--text);">${showError ? "Could not load print board" : "Live Print Board Not Connected"}</div>
          <div class="muted" style="font-size:13.5px;max-width:340px;">${esc(showError ? state.publicTrackerError || "Check your connection and try again." : "Add the getPublicOrders action to your Google Apps Script to display live pending order statuses to all customers.")}</div>
          <button type="button" class="btn btn-primary" id="trackerRetryBtn" style="margin-top:6px;" ${state.isLoadingPublicOrders ? "disabled" : ""}>${state.isLoadingPublicOrders ? "Checking…" : "↻ Refresh Board"}</button>
        </div>
      `;
    } else {
      const filtersHtml = `
        <div class="stack-sm">
          <div class="input-wrap">
            <input id="trackerSearchInput" class="input with-clear" type="search" placeholder="Search item or your name…" value="${esc(state.trackerSearch)}" />
            ${state.trackerSearch ? `<button type="button" class="clear-btn" id="clearTrackerSearch" aria-label="Clear search">×</button>` : ""}
          </div>
          <div class="chip-row">
            <button type="button" class="chip ${!state.trackerStatusFilter ? "active" : ""}" data-tracker-status="">All (${activeSource.length})</button>
            ${stages.map((st) => `<button type="button" class="chip ${state.trackerStatusFilter === st ? "active" : ""}" data-tracker-status="${st}">${shortLabels[st]} (${counts[st]})</button>`).join("")}
          </div>
        </div>
      `;

      const cardsHtml =
        filtered.length === 0
          ? `<div class="card tracker-state-card">
               <div class="tracker-state-icon">${cubeSvg}</div>
               <div style="font-size:16px;font-weight:800;">${!q && !state.trackerStatusFilter ? "All clear!" : "No matching prints"}</div>
               <div class="muted" style="font-size:13.5px;">${!q && !state.trackerStatusFilter ? "No pending 3D prints in the queue right now." : "Try clearing your search or status filter."}</div>
             </div>`
          : filtered
              .map((o, idx) => {
                const imgSrc = safeUrl(resolveOrderPhotoUrl(o), 400);
                const imgLoadAttr = idx < 3 ? 'loading="eager" fetchpriority="high" decoding="async"' : 'loading="lazy" decoding="async"';
                const requester = extractPublicRequesterName(o);
                const colorTag = extractRequestedColorTag(o);
                const isCustom = isCustomRequestOrder(o);
                const activeIdx = Math.max(0, stages.indexOf(o.status));
                const accent = colorMap[o.status] || "#145365";
                const bg = bgMap[o.status] || "#F1F5F9";
                const pct = activeIdx === 0 ? 0 : (activeIdx / (stages.length - 1)) * 100;

                return `
                  <div class="tracker-card ${o.status === "Printing" ? "is-printing" : ""}">
                    <div class="tracker-card-img ${isCustom && imgSrc ? "custom-bg" : ""}">
                      ${imgSrc ? `<img src="${esc(imgSrc)}" alt="${esc(o.name)}" class="${isCustom ? "fit" : ""}" ${imgLoadAttr} />` : `<span class="gallery-placeholder">${categoryEmoji(o.category)}</span>`}
                      ${o.category ? `<span class="tracker-cat-pill">${esc(o.category)}</span>` : ""}
                      ${o.qty > 1 ? `<span class="tracker-qty-pill">×${o.qty}</span>` : ""}
                    </div>
                    <div class="tracker-card-body">
                      <div class="tracker-title-row">
                        <div class="tracker-item-title">${esc(o.name || "3D Print Order")}</div>
                        <span class="tracker-flight-pill" style="background:${bg};color:${accent};">${flightTags[o.status] || esc(o.status.toUpperCase())}</span>
                      </div>
                      <div class="tracker-requester-row">
                        <span class="tracker-person-icon" aria-hidden="true">👤</span>
                        <span class="tracker-requester-name">${esc(requester)}</span>
                        ${colorTag ? `<span class="tracker-color-pill">${esc(colorTag)}</span>` : ""}
                        ${o.date ? `<span class="tracker-date-tag">${esc(o.date)}</span>` : ""}
                      </div>
                      <div class="tracker-progress-box">
                        <div class="tracker-track-line-wrap">
                          <div class="tracker-track-dashed"></div>
                          <div class="tracker-track-solid" style="width:${pct}%;background:${accent};"></div>
                          <div class="tracker-nodes-row">
                            ${stages
                              .map((st, idx) => {
                                const done = idx < activeIdx;
                                const curr = idx === activeIdx;
                                const cls = curr ? "current" : done ? "done" : "";
                                const style = curr || done ? `background:${accent};border-color:${accent};` : "";
                                return `<span class="tracker-node ${cls}" style="${style}">${curr ? (stageSvg[st] || "•") : done ? "✓" : ""}</span>`;
                              })
                              .join("")}
                          </div>
                        </div>
                        <div class="tracker-labels-row">
                          ${stages
                            .map((st, idx) => {
                              const curr = idx === activeIdx;
                              const done = idx < activeIdx;
                              const style = curr ? `color:${accent};font-weight:800;` : done ? "color:var(--text);font-weight:600;" : "";
                              return `<span style="${style}">${shortLabels[st]}</span>`;
                            })
                            .join("")}
                        </div>
                      </div>
                    </div>
                  </div>
                `;
              })
              .join("");

      bodyHtml = `${filtersHtml}<div class="stack-md" style="margin-top:4px;">${cardsHtml}</div>`;
    }

    return `<div class="stack-md">${heroHtml}${previewBanner}${bodyHtml}</div>`;
  }

  function renderOrderEntry() {
    const isAdmin = state.appMode === "ADMIN_DASHBOARD";
    const activeTab = isAdmin
      ? state.isGalleryMode ? "GALLERY" : "REVIEW"
      : state.customerViewTab || (state.isGalleryMode ? "GALLERY" : "REVIEW");
    const cats = getCategories();
    const term = state.itemSearch.trim().toLowerCase();
    const filtered = state.items.filter((it) => {
      const catOk = state.selectedCategory === "All" || it.category === state.selectedCategory;
      const qOk =
        !term ||
        it.name.toLowerCase().includes(term) ||
        it.category.toLowerCase().includes(term);
      return catOk && qOk;
    });
    const units = cartTotalUnits();
    const trackerCount = getTrackerOrders().length;

    let html = `
      <div class="mode-switcher ${!isAdmin ? "three-col" : ""}">
        <button type="button" class="mode-tab ${activeTab === "GALLERY" ? "active" : ""}" id="tabGallery">${isAdmin ? "Visual Gallery" : "Gallery"}</button>
        <button type="button" class="mode-tab ${activeTab === "REVIEW" ? "active" : ""}" id="tabForm">${isAdmin ? "Order Form" : "Review"}${units > 0 ? ` (${units})` : ""}</button>
        ${
          !isAdmin
            ? `<button type="button" class="mode-tab ${activeTab === "TRACKER" ? "active" : ""}" id="tabTracker" style="display:inline-flex;align-items:center;justify-content:center;gap:5px;"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2 3 7v10l9 5 9-5V7l-9-5Z"/><path d="m3 7 9 5 9-5"/><path d="M12 12v10"/></svg>Tracker${trackerCount > 0 ? ` (${trackerCount})` : ""}</button>`
            : ""
        }
      </div>
      ${
        !isAdmin && activeTab !== "TRACKER"
          ? `<button type="button" class="custom-req-banner" id="openCustomRequestBtn">
              <span class="custom-req-icon" aria-hidden="true">✨</span>
              <span class="flex-1" style="text-align:left;">
                <span class="custom-req-title">Custom Print Request</span>
                <span class="custom-req-sub">Send a photo &amp; details for a custom quote</span>
              </span>
              <span class="custom-req-arrow" aria-hidden="true">→</span>
            </button>`
          : ""
      }
    `;

    if (activeTab === "TRACKER") {
      html += renderOrderTrackerHtml();
    } else if (activeTab === "GALLERY") {
      const qtyByName = new Map();
      state.cart.forEach((c) => {
        qtyByName.set(c.itemName, (qtyByName.get(c.itemName) || 0) + c.qty);
      });

      html += `
        <div class="stack-sm">
          <div class="input-wrap">
            <input id="gallerySearch" class="input with-clear" type="search" placeholder="Search Grinch, Spidey, Stitch…" value="${esc(state.itemSearch)}" />
            ${state.itemSearch ? `<button type="button" class="clear-btn" id="clearGallerySearch" aria-label="Clear search">×</button>` : ""}
          </div>
          <div class="chip-row">
            ${cats.map((c) => `<button type="button" class="chip ${state.selectedCategory === c ? "active" : ""}" data-cat="${esc(c)}">${esc(c)}</button>`).join("")}
          </div>
          ${
            filtered.length === 0
              ? state.items.length === 0 && state.isSyncing
                ? `<div class="gallery-grid" aria-busy="true" aria-label="Loading catalog">
                    ${Array.from({ length: 6 })
                      .map(
                        () => `
                      <div class="gallery-card skeleton-card">
                        <div class="gallery-img-box skeleton-shimmer"></div>
                        <div class="gallery-body">
                          <div class="skeleton-line w-75 skeleton-shimmer"></div>
                          <div class="skeleton-line w-45 skeleton-shimmer"></div>
                          <div class="skeleton-btn skeleton-shimmer"></div>
                        </div>
                      </div>`
                      )
                      .join("")}
                  </div>`
                : `<div class="card empty-state">${state.items.length === 0 ? "Loading catalog from Google Sheet…" : "No matching items found."}</div>`
              : `<div class="gallery-grid">
                  ${filtered
                    .map((it, idx) => {
                      const imgSrc = safeUrl(it.photoUrl, 400);
                      const imgLoadAttr = idx < 6 ? 'loading="eager" fetchpriority="high" decoding="async"' : 'loading="lazy" decoding="async"';
                      const inCart = qtyByName.get(it.name) || 0;
                      const isFlashing = justAddedItems.has(it.name);
                      const estTime = formatEstimatedBuildTime(it.time);
                      const specParts = [];
                      if (it.size) specParts.push(it.size);
                      if (estTime) specParts.push(`Est. ${estTime}`);
                      return `
                        <div class="gallery-card" data-item-name="${esc(it.name)}" data-card-idx="${idx}">
                          <div class="gallery-img-box" data-pick-idx="${idx}">
                            ${imgSrc ? `<img src="${esc(imgSrc)}" alt="${esc(it.name)}" ${imgLoadAttr} />` : `<span class="gallery-placeholder">${categoryEmoji(it.category)}</span>`}
                            <span class="price-badge notranslate" translate="no">${money(it.price)}</span>
                            ${imgSrc ? `<span class="not-actual-size-badge">${esc(getNotActualSizeText())}</span>` : ""}
                            ${inCart > 0 ? `<span class="cart-badge-pill${isFlashing ? " badge-pop" : ""}">${inCart} in order</span>` : ""}
                          </div>
                          <div class="gallery-body">
                            <div class="gallery-title">${esc(it.name)}</div>
                            <div class="gallery-cat">${esc(it.category)}</div>
                            ${specParts.length ? `<div class="gallery-meta">${esc(specParts.join(" • "))}</div>` : ""}
                            <div class="gallery-actions">
                              ${
                                isFlashing
                                  ? `<button type="button" class="btn btn-sm flex-1 gallery-add-btn added-flash" data-quick-idx="${idx}">✓ Added!</button>`
                                  : inCart > 0
                                  ? `<div class="gallery-stepper">
                                      <button type="button" class="gallery-step-btn" data-gallery-dec="${idx}" aria-label="Remove one ${esc(it.name)}">−</button>
                                      <span class="gallery-step-count">${inCart} in order</span>
                                      <button type="button" class="gallery-step-btn plus" data-quick-idx="${idx}" aria-label="Add one more ${esc(it.name)}">+</button>
                                    </div>`
                                  : `<button type="button" class="btn btn-orange-soft btn-sm flex-1 gallery-add-btn" data-quick-idx="${idx}">+ Add</button>`
                              }
                            </div>
                          </div>
                        </div>`;
                    })
                    .join("")}
                </div>`
          }
        </div>
      `;
    } else if (!isAdmin) {
      const successHtml = state.submitBanner
        ? `<div class="success-banner review-success">
            <div class="bold">${esc(state.submitBanner)}</div>
            ${
              state.lastSummary
                ? `<button type="button" class="btn btn-outline btn-block" id="shareSummaryBtn" style="color:var(--paid-fg);border-color:rgba(27,126,67,0.45);">Share Order Summary</button>`
                : ""
            }
          </div>`
        : "";

      const totalEstTime = formatTotalEstimatedBuildTime(state.cart);
      const itemsSectionHtml =
        state.cart.length === 0
          ? `<div class="card review-empty">
              <div class="review-empty-icon" aria-hidden="true">🛍️</div>
              <div class="review-empty-title">Your order is empty</div>
              <div class="muted small">Browse the Visual Gallery and tap <strong>+ Add</strong> on any item you’d like.</div>
              <button type="button" class="btn btn-primary" id="browseGalleryBtn">Browse Visual Gallery</button>
            </div>`
          : `<div class="card review-card">
              <div class="row-between review-card-head">
                <span class="review-section-title">Items (${units})</span>
                <button type="button" class="btn-text-danger small bold" id="clearCartBtn">Clear All</button>
              </div>
              <div class="review-item-list">
                ${state.cart
                  .map((c, i) => {
                    const estTime = formatEstimatedBuildTime(c.printTime);
                    const subParts = [money(c.unitPrice) + " each"];
                    if (c.size) subParts.push(c.size);
                    if (estTime) subParts.push(`Est. ${estTime}`);
                    const colorDef = c.color
                      ? FILAMENT_COLORS.find((fc) => fc.label.toLowerCase() === c.color.toLowerCase())
                      : null;
                    const isColorOpen = state.expandedCartColorIdx === i;
                    return `
                  <div class="review-item-block${i < state.cart.length - 1 ? " with-divider" : ""}">
                    <div class="review-item-row">
                      ${thumbHtml(c.photoUrl, c.category, c.itemName, true)}
                      <div class="review-item-meta">
                        <div class="review-item-name">${esc(c.itemName)}</div>
                        <div class="muted small notranslate" translate="no">${esc(subParts.join(" • "))}</div>
                        <button type="button" class="review-color-toggle${c.color ? " has-color" : ""}" data-toggle-color-idx="${i}">
                          ${colorDef ? `<span class="swatch-dot" style="background:${colorDef.css};width:11px;height:11px;"></span>` : ""}
                          <span>${c.color ? `Color: ${esc(c.color)}` : "Choose color (optional)"}</span>
                          <span class="muted" style="font-size:10px;">${isColorOpen ? "▲" : "▼"}</span>
                        </button>
                      </div>
                      <div class="review-item-right">
                        <div class="review-qty-pill">
                          <button type="button" class="review-qty-btn" data-cart-dec="${i}" aria-label="Decrease quantity of ${esc(c.itemName)}">−</button>
                          <span class="review-qty-val">${c.qty}</span>
                          <button type="button" class="review-qty-btn" data-cart-inc="${i}" aria-label="Increase quantity of ${esc(c.itemName)}">+</button>
                        </div>
                        <div class="review-line-total notranslate" translate="no">${money(c.unitPrice * c.qty)}</div>
                      </div>
                    </div>
                    ${
                      isColorOpen
                        ? `<div class="review-color-tray">
                            <div class="chip-row">
                              <button type="button" class="chip ${!c.color ? "active" : ""}" data-item-color-idx="${i}" data-item-color="">Any</button>
                              ${FILAMENT_COLORS.map(
                                (col) => `
                                <button type="button" class="chip ${c.color && c.color.toLowerCase() === col.label.toLowerCase() ? "active" : ""}" data-item-color-idx="${i}" data-item-color="${esc(col.label)}">
                                  <span class="swatch-dot" style="background:${col.css};"></span>
                                  <span>${esc(col.label)}</span>
                                </button>`
                              ).join("")}
                            </div>
                          </div>`
                        : ""
                    }
                  </div>`;
                  })
                  .join("")}
              </div>
              <button type="button" class="btn btn-orange-soft btn-block review-add-more" id="addMoreItemsBtn">+ Add More Items</button>
            </div>`;

      html += `
        <div class="review-stack">
          ${successHtml}

          <div class="review-header">
            <div class="flex-1">
              <h2 class="review-title">Confirm Your Order</h2>
              <p class="muted small">Check your items, pick colors if you’d like, and add your name below.</p>
            </div>
            ${units > 0 ? `<span class="review-count-pill">${units} ${units === 1 ? "item" : "items"}</span>` : ""}
          </div>

          ${itemsSectionHtml}

          <div class="card review-card stack-md">
            <div class="review-section-title">Your Details</div>

            <div>
              <label class="field-label" for="orderNoteInput">Your Name *</label>
              <input id="orderNoteInput" class="input${state.orderNoteError ? " error" : ""}" type="text" autocomplete="name" placeholder="Enter your name" value="${esc(state.orderNote)}" />
              ${
                state.orderNoteError
                  ? `<div class="field-error">${esc(state.orderNoteError)}</div>`
                  : `<div class="muted small" style="margin-top:4px;">Required so we know who placed this order</div>`
              }
            </div>

            <div>
              <label class="field-label" for="orderOptionalNoteInput">Note (Optional)</label>
              <textarea id="orderOptionalNoteInput" class="input review-textarea" rows="3" placeholder="Special requests, pickup timing, gift note…">${esc(state.orderOptionalNote)}</textarea>
            </div>
          </div>

          <div class="review-total-card">
            <div class="row-between" style="align-items:flex-end;">
              <div>
                <div class="review-total-label">Order Total</div>
                <div class="review-total-sub">${units > 0 ? `${units} ${units === 1 ? "item" : "items"} selected` : "No items added yet"}</div>
                ${totalEstTime ? `<div class="review-est-time">⏱ Est. ${esc(totalEstTime)} incl. cleanup</div>` : ""}
              </div>
              <div class="review-total-amount notranslate" translate="no">${money(cartTotalAmount())}</div>
            </div>
            <button type="button" class="btn review-submit-btn btn-block" id="submitOrderBtn" ${state.cart.length > 0 ? "" : "disabled"}>
              ${
                state.cart.length > 0
                  ? `Submit Order • ${money(cartTotalAmount())}`
                  : "Submit Order"
              }
            </button>
          </div>
        </div>
      `;
    } else {
      const sel = state.selectedItem;
      html += `
        <div class="card stack-md">
          <h2 style="font-size:20px;color:var(--teal);">Place Your Order</h2>

          <div>
            <label class="field-label">Category</label>
            <div class="chip-row">
              ${cats.map((c) => `<button type="button" class="chip ${state.selectedCategory === c ? "active" : ""}" data-cat="${esc(c)}">${esc(c)}</button>`).join("")}
            </div>
          </div>

          <div>
            <div class="row-between" style="margin-bottom:4px;">
              <label class="field-label" style="margin:0;">Item Name</label>
              <button type="button" class="btn-text small bold" id="toggleDropdownBtn">${state.isDropdownOpen ? "Hide List" : `Browse All (${filtered.length})`}</button>
            </div>
            <div class="input-wrap">
              <input id="itemSearchInput" class="input with-clear" type="text" placeholder="Search Grinch, Spidey, Stitch…" value="${esc(state.itemSearch)}" />
              ${state.itemSearch || sel ? `<button type="button" class="clear-btn" id="clearItemBtn" aria-label="Clear item">×</button>` : ""}
            </div>
            ${
              state.isDropdownOpen
                ? `<div class="dropdown-list">
                    ${
                      filtered.length === 0
                        ? `<div class="empty-state small">No items match your search.</div>`
                        : filtered
                            .map(
                              (it, idx) => `
                          <button type="button" class="dropdown-item" data-choose-idx="${idx}">
                            ${thumbHtml(it.photoUrl, it.category, it.name, true)}
                            <div class="flex-1">
                              <div class="bold" style="font-size:14px;">${esc(it.name)}</div>
                              <div class="muted small">${esc(it.category)}</div>
                            </div>
                            <div class="bold teal notranslate" translate="no">${money(it.price)}</div>
                          </button>`
                            )
                            .join("")
                    }
                  </div>`
                : ""
            }
          </div>

          ${
            isAdmin && sel
              ? `<div>
                  <label class="field-label">Price Tier (Admin)</label>
                  <div class="chip-row">
                    ${[
                      ["SALE", `Sale ${money(sel.price)}`],
                      ["AMIGO", `Amigo ${money(sel.amigo)}`],
                      ["REGULAR", `Regular ${money(sel.regular)}`],
                      ["CUSTOM", "Custom"]
                    ]
                      .map(
                        ([tier, lbl]) =>
                          `<button type="button" class="chip ${state.priceTier === tier ? "active" : ""}" data-tier="${tier}">${esc(lbl)}</button>`
                      )
                      .join("")}
                  </div>
                </div>`
              : ""
          }

          <div class="row" style="align-items:flex-end;">
            ${
              isAdmin
                ? `<div class="flex-1">
                    <label class="field-label">Unit Price ($)</label>
                    <input id="unitPriceInput" class="input" type="number" step="0.01" min="0" inputmode="decimal" value="${esc(state.unitPriceInput)}" />
                  </div>`
                : `<div class="flex-1">
                    <label class="field-label">Unit Price</label>
                    <div class="input" style="display:flex;align-items:center;background:var(--surface-alt);font-weight:800;color:var(--teal);">${money(currentUnitPrice())}</div>
                  </div>`
            }
            <div style="width:142px;">
              <label class="field-label">Quantity</label>
              <div class="qty-box">
                <button type="button" class="qty-btn" id="qtyMinus" aria-label="Decrease">−</button>
                <span class="bold" style="font-size:16px;">${state.quantity}</span>
                <button type="button" class="qty-btn" id="qtyPlus" aria-label="Increase">+</button>
              </div>
            </div>
          </div>

          <button type="button" class="btn btn-orange-soft btn-block" id="addToCartBtn" ${sel ? "" : "disabled"}>+ Add Item to Order</button>

          ${
            state.cart.length > 0
              ? `<div class="card tight" style="background:var(--surface-alt);">
                  <div class="row-between" style="margin-bottom:6px;">
                    <span class="bold small">Items in This Order (${units})</span>
                    <button type="button" class="btn-text-danger small bold" id="clearCartBtn">Clear All</button>
                  </div>
                  ${state.cart
                    .map(
                      (c, i) => `
                    <div class="row" style="padding:6px 0;${i < state.cart.length - 1 ? "border-bottom:1px solid var(--border);" : ""}">
                      ${thumbHtml(c.photoUrl, c.category, c.itemName, true)}
                      <div class="flex-1">
                        <div class="bold" style="font-size:13.5px;">${esc(c.itemName)}</div>
                        <div class="muted small">${money(c.unitPrice)} each${c.color ? ` • ${esc(c.color)}` : ""}</div>
                      </div>
                      <button type="button" class="qty-btn" style="width:34px;height:34px;" data-cart-dec="${i}">−</button>
                      <span class="bold">${c.qty}</span>
                      <button type="button" class="qty-btn" style="width:34px;height:34px;" data-cart-inc="${i}">+</button>
                      <span class="bold teal notranslate" translate="no" style="min-width:56px;text-align:right;">${money(c.unitPrice * c.qty)}</span>
                    </div>`
                    )
                    .join("")}
                </div>`
              : ""
          }

          <div>
            <div class="row-between" style="margin-bottom:4px;">
              <label class="field-label" style="margin:0;">Filament Color (Optional)</label>
              ${state.filamentColor ? `<span class="small bold teal">${esc(state.filamentColor)}</span>` : ""}
            </div>
            <div class="chip-row">
              ${FILAMENT_COLORS.map(
                (col) => `
                <button type="button" class="chip ${state.filamentColor === col.label ? "active" : ""}" data-color="${esc(col.label)}">
                  <span class="swatch-dot" style="background:${col.css};"></span>
                  <span>${esc(col.label)}</span>
                </button>`
              ).join("")}
            </div>
          </div>

          <div>
            <label class="field-label" for="orderNoteInput">Your Name *</label>
            <input id="orderNoteInput" class="input${state.orderNoteError ? " error" : ""}" type="text" placeholder="Enter customer name" value="${esc(state.orderNote)}" />
            ${
              state.orderNoteError
                ? `<div class="field-error">${esc(state.orderNoteError)}</div>`
                : `<div class="muted small" style="margin-top:4px;">Required so we know who placed this order</div>`
            }
          </div>

          <div>
            <label class="field-label" for="orderOptionalNoteInput">Note (Optional)</label>
            <textarea id="orderOptionalNoteInput" class="input review-textarea" rows="2" placeholder="Special requests, pickup timing, gift note…">${esc(state.orderOptionalNote)}</textarea>
          </div>

          <div class="total-banner">
            <span class="bold">Order Total${units > 0 ? ` (${units} ${units === 1 ? "item" : "items"})` : ""}</span>
            <span class="val notranslate" translate="no">${money(displayOrderTotal())}</span>
          </div>

          ${
            state.submitBanner
              ? `<div class="success-banner">
                  <div>${esc(state.submitBanner)}</div>
                  ${
                    state.lastSummary
                      ? `<button type="button" class="btn btn-outline btn-block" id="shareSummaryBtn" style="color:var(--paid-fg);border-color:rgba(27,126,67,0.45);">Share Order Summary</button>`
                      : ""
                  }
                </div>`
              : ""
          }

          <button type="button" class="btn btn-primary btn-block" id="submitOrderBtn" ${sel || state.cart.length > 0 ? "" : "disabled"} style="min-height:52px;font-size:15.5px;">
            ${
              state.cart.length > 0
                ? `Submit Work Order (${units} ${units === 1 ? "item" : "items"} — ${money(cartTotalAmount())})`
                : "Submit Work Order"
            }
          </button>
        </div>
      `;
    }

    mainContent.innerHTML = html;

    // Bind events
    document.getElementById("tabGallery").onclick = () => {
      state.isGalleryMode = true;
      state.customerViewTab = "GALLERY";
      render();
    };
    document.getElementById("tabForm").onclick = () => {
      state.isGalleryMode = false;
      state.customerViewTab = "REVIEW";
      render();
    };
    const tabTrackerEl = document.getElementById("tabTracker");
    if (tabTrackerEl) {
      tabTrackerEl.onclick = () => {
        state.isGalleryMode = false;
        state.customerViewTab = "TRACKER";
        render();
        if (
          !state.isLoadingPublicOrders &&
          (!hasFetchedPublicOrdersLive || state.publicTrackerStatus !== "READY")
        ) {
          refreshPublicOrders(false);
        }
      };
    }
    const customReqBtn = document.getElementById("openCustomRequestBtn");
    if (customReqBtn) customReqBtn.onclick = openCustomRequestModal;

    mainContent.querySelectorAll("[data-cat]").forEach((btn) => {
      btn.onclick = () => {
        state.selectedCategory = btn.dataset.cat;
        if (!state.isGalleryMode) state.isDropdownOpen = true;
        render();
      };
    });

    if (activeTab === "TRACKER") {
      const retryBtn = document.getElementById("trackerRetryBtn");
      if (retryBtn) retryBtn.onclick = () => refreshPublicOrders(true);
      const ts = document.getElementById("trackerSearchInput");
      if (ts) {
        ts.oninput = (e) => {
          state.trackerSearch = e.target.value;
          const pos = ts.selectionStart;
          render();
          const next = document.getElementById("trackerSearchInput");
          if (next) { next.focus(); next.setSelectionRange(pos, pos); }
        };
      }
      const clrTs = document.getElementById("clearTrackerSearch");
      if (clrTs) clrTs.onclick = () => { state.trackerSearch = ""; render(); };
      mainContent.querySelectorAll("[data-tracker-status]").forEach((btn) => {
        btn.onclick = () => {
          const val = btn.dataset.trackerStatus || null;
          state.trackerStatusFilter = state.trackerStatusFilter === val ? null : val;
          render();
        };
      });
    } else if (activeTab === "GALLERY") {
      const gs = document.getElementById("gallerySearch");
      if (gs) {
        gs.oninput = (e) => {
          state.itemSearch = e.target.value;
          const pos = gs.selectionStart;
          render();
          const next = document.getElementById("gallerySearch");
          if (next) { next.focus(); next.setSelectionRange(pos, pos); }
        };
      }
      const clr = document.getElementById("clearGallerySearch");
      if (clr) clr.onclick = () => { state.itemSearch = ""; render(); };

      mainContent.querySelectorAll(".gallery-card[data-card-idx]").forEach((card) => {
        card.__item = filtered[Number(card.dataset.cardIdx)] || null;
      });
      mainContent.querySelectorAll("[data-pick-idx]").forEach((el) => {
        el.onclick = () => {
          const it = filtered[Number(el.dataset.pickIdx)];
          if (it) openPhotoPreview(it);
        };
      });
      mainContent.querySelectorAll("[data-quick-idx]").forEach((el) => {
        el.onclick = () => {
          const it = filtered[Number(el.dataset.quickIdx)];
          if (it) quickAddToCart(it);
        };
      });
      mainContent.querySelectorAll("[data-gallery-dec]").forEach((el) => {
        el.onclick = () => {
          const it = filtered[Number(el.dataset.galleryDec)];
          if (it) decrementGalleryItem(it);
        };
      });
    } else {
      const isEl = document.getElementById("itemSearchInput");
      if (isEl) {
        isEl.oninput = (e) => {
          state.itemSearch = e.target.value;
          state.isDropdownOpen = true;
          state.submitBanner = "";
          const pos = isEl.selectionStart;
          render();
          const next = document.getElementById("itemSearchInput");
          if (next) { next.focus(); next.setSelectionRange(pos, pos); }
        };
        isEl.onfocus = () => {
          if (!state.isDropdownOpen) { state.isDropdownOpen = true; render(); }
        };
      }
      const toggleDd = document.getElementById("toggleDropdownBtn");
      if (toggleDd) toggleDd.onclick = () => { state.isDropdownOpen = !state.isDropdownOpen; render(); };

      const clrItem = document.getElementById("clearItemBtn");
      if (clrItem) clrItem.onclick = () => {
        state.selectedItem = null; state.itemSearch = ""; state.unitPriceInput = "0.00"; state.quantity = 1; render();
      };

      mainContent.querySelectorAll("[data-choose-idx]").forEach((btn) => {
        btn.onclick = () => chooseItem(filtered[Number(btn.dataset.chooseIdx)]);
      });

      mainContent.querySelectorAll("[data-tier]").forEach((btn) => {
        btn.onclick = () => {
          const tier = btn.dataset.tier;
          state.priceTier = tier;
          if (state.selectedItem) {
            if (tier === "SALE") state.unitPriceInput = state.selectedItem.price.toFixed(2);
            if (tier === "AMIGO") state.unitPriceInput = state.selectedItem.amigo.toFixed(2);
            if (tier === "REGULAR") state.unitPriceInput = state.selectedItem.regular.toFixed(2);
          }
          render();
        };
      });

      const up = document.getElementById("unitPriceInput");
      if (up) up.oninput = (e) => {
        state.unitPriceInput = e.target.value;
        state.priceTier = "CUSTOM";
        const totalVal = mainContent.querySelector(".total-banner .val");
        if (totalVal && state.cart.length === 0) totalVal.textContent = money(displayOrderTotal());
      };

      const qMinus = document.getElementById("qtyMinus");
      if (qMinus) qMinus.onclick = () => { state.quantity = Math.max(1, state.quantity - 1); render(); };
      const qPlus = document.getElementById("qtyPlus");
      if (qPlus) qPlus.onclick = () => { state.quantity = Math.min(999, state.quantity + 1); render(); };
      const addCartBtn = document.getElementById("addToCartBtn");
      if (addCartBtn) addCartBtn.onclick = addSelectedToCart;

      const browseBtn = document.getElementById("browseGalleryBtn");
      if (browseBtn) browseBtn.onclick = () => { state.isGalleryMode = true; render(); };
      const addMoreBtn = document.getElementById("addMoreItemsBtn");
      if (addMoreBtn) addMoreBtn.onclick = () => { state.isGalleryMode = true; render(); };

      const clrCart = document.getElementById("clearCartBtn");
      if (clrCart) clrCart.onclick = () => {
        state.cart = [];
        state.expandedCartColorIdx = -1;
        persistCart([]);
        render();
      };

      mainContent.querySelectorAll("[data-cart-dec]").forEach((b) => {
        b.onclick = () => {
          const i = Number(b.dataset.cartDec);
          state.cart[i].qty -= 1;
          if (state.cart[i].qty <= 0) {
            state.cart.splice(i, 1);
            if (state.expandedCartColorIdx === i) state.expandedCartColorIdx = -1;
            else if (state.expandedCartColorIdx > i) state.expandedCartColorIdx -= 1;
          }
          persistCart(state.cart);
          render();
        };
      });
      mainContent.querySelectorAll("[data-cart-inc]").forEach((b) => {
        b.onclick = () => {
          const i = Number(b.dataset.cartInc);
          state.cart[i].qty += 1;
          persistCart(state.cart);
          render();
        };
      });

      mainContent.querySelectorAll("[data-toggle-color-idx]").forEach((btn) => {
        btn.onclick = () => {
          const i = Number(btn.dataset.toggleColorIdx);
          state.expandedCartColorIdx = state.expandedCartColorIdx === i ? -1 : i;
          render();
        };
      });

      mainContent.querySelectorAll("[data-item-color-idx]").forEach((btn) => {
        btn.onclick = () => {
          const i = Number(btn.dataset.itemColorIdx);
          setCartItemColor(i, btn.dataset.itemColor || "");
        };
      });

      mainContent.querySelectorAll("[data-color]").forEach((btn) => {
        btn.onclick = () => {
          const col = btn.dataset.color;
          state.filamentColor = state.filamentColor === col ? null : col;
          render();
        };
      });

      const noteInput = document.getElementById("orderNoteInput");
      if (noteInput) {
        noteInput.oninput = (e) => {
          state.orderNote = e.target.value;
          if (!isAdmin) {
            savedCustomerName = e.target.value;
            persistCustomerName(e.target.value);
          }
          if (state.orderNoteError && state.orderNote.trim()) {
            state.orderNoteError = "";
            noteInput.classList.remove("error");
            const errEl = noteInput.parentElement?.querySelector(".field-error");
            if (errEl) {
              errEl.className = "muted small";
              errEl.style.marginTop = "4px";
              errEl.textContent = "Required so we know who placed this order";
            }
          }
        };
      }

      const optNoteInput = document.getElementById("orderOptionalNoteInput");
      if (optNoteInput) {
        optNoteInput.oninput = (e) => {
          state.orderOptionalNote = e.target.value;
        };
      }

      const shareBtn = document.getElementById("shareSummaryBtn");
      if (shareBtn && state.lastSummary) {
        shareBtn.onclick = () => shareOrderSummary(state.lastSummary);
      }

      const submitBtn = document.getElementById("submitOrderBtn");
      if (submitBtn) submitBtn.onclick = requestSubmitOrder;
    }
  }

  function renderAdminLock() {
    mainContent.innerHTML = `
      <div class="lock-wrapper">
        <div class="card lock-card stack-md">
          <img src="./apple-touch-icon.png" alt="Crea3D" class="lock-logo" />
          <h2 style="font-size:24px;color:var(--teal);">Crea3D Admin</h2>
          <p class="muted small" style="margin:0;">Manage print queue, past sales, photos &amp; margins</p>

          <form id="adminLoginForm" class="stack-sm" style="text-align:left;">
            <label class="field-label" for="adminPwdInput">Admin Password</label>
            <input id="adminPwdInput" class="input" type="password" autocomplete="current-password" placeholder="Enter admin password" />
            ${state.loginError ? `<div class="error-text">${esc(state.loginError)}</div>` : ""}
            <button type="submit" class="btn btn-primary btn-block" ${state.isUnlocking ? "disabled" : ""}>
              ${state.isUnlocking ? "Unlocking…" : "Unlock Admin App"}
            </button>
          </form>

          <p class="muted small" style="margin:0;background:var(--surface-alt);padding:9px 11px;border-radius:10px;">
            Tip: Let Safari save your password to unlock with <strong>Face ID / Touch ID</strong> in one tap.
          </p>

          <button type="button" class="btn btn-text" id="backToOrderBtn">← Back to Customer Order Form</button>
        </div>
      </div>
    `;
    document.getElementById("adminLoginForm").onsubmit = (e) => {
      e.preventDefault();
      unlockAdmin(document.getElementById("adminPwdInput").value);
    };
    document.getElementById("backToOrderBtn").onclick = () => {
      state.appMode = "CUSTOMER_ORDER";
      state.isGalleryMode = true;
      state.loginError = "";
      render();
    };
  }

  function renderActiveOrders() {
    const pendingOrders = state.orders
      .filter(isOrderPendingReview)
      .sort((a, b) => b.rowNumber - a.rowNumber);
    const approvedOrders = state.orders.filter((o) => !isOrderPendingReview(o));

    const openRev = approvedOrders.reduce((s, o) => s + o.price, 0);
    const completeCnt = approvedOrders.filter((o) => o.status === "Complete").length;
    const deliveredCnt = approvedOrders.filter((o) => o.status === "Delivered").length;
    const wl = computeWorkload();
    const batches = computeBatchSummary();
    const batchableCount = batches.filter((b) => b.totalUnits >= 2).length;

    const q = state.orderSearch.trim().toLowerCase();
    const matchesQuery = (o) =>
      !q || o.name.toLowerCase().includes(q) || displayOrderNote(o).toLowerCase().includes(q);
    const isPendingFilter = state.orderStatusFilter === "PENDING_REVIEW";

    const visiblePending =
      !state.orderStatusFilter || isPendingFilter ? pendingOrders.filter(matchesQuery) : [];
    const visibleApproved = isPendingFilter
      ? []
      : approvedOrders
          .filter((o) => {
            const sOk = !state.orderStatusFilter || o.status === state.orderStatusFilter;
            return sOk && matchesQuery(o);
          })
          .sort((a, b) => (STATUS_RANK[a.status] || 9) - (STATUS_RANK[b.status] || 9) || b.rowNumber - a.rowNumber);

    const groups = new Map();
    if (!state.orderStatusFilter) {
      ACTIVE_STATUSES.forEach((s) => {
        const list = visibleApproved.filter((o) => o.status === s);
        if (list.length > 0) groups.set(s, list);
      });
    } else if (!isPendingFilter && visibleApproved.length > 0) {
      groups.set(state.orderStatusFilter, visibleApproved);
    }

    const flaggedTests = approvedOrders.filter(
      (o) => (looksLikeTestOrder(o) || isMissingNameOrder(o)) && o.rowNumber >= 0
    );
    const selectedRecords = state.orders.filter((o) => state.selectedRows.has(o.rowNumber) && o.rowNumber >= 0);
    const allVisible = [...visiblePending, ...visibleApproved];
    const visibleSavedIds = allVisible.filter((o) => o.rowNumber >= 0).map((o) => o.rowNumber);
    const allVisibleSelected =
      visibleSavedIds.length > 0 && visibleSavedIds.every((id) => state.selectedRows.has(id));

    let html = `
      <div class="stack-md">
        ${
          state.isUpdatingFromCache
            ? `<div class="sync-banner">Showing saved copy • loading live Google Sheet…</div>`
            : state.lastSyncedLabel
            ? `<div class="sync-caption">Live Google Sheet synced at ${esc(state.lastSyncedLabel)}</div>`
            : ""
        }
        <div class="kpi-row">
          <div class="kpi-card"><div class="kpi-label">Active</div><div class="kpi-value">${approvedOrders.length}</div></div>
          <div class="kpi-card"><div class="kpi-label">Open Rev</div><div class="kpi-value notranslate" translate="no">${money(openRev)}</div></div>
          <div class="kpi-card"><div class="kpi-label">Ready/Deliv</div><div class="kpi-value">${completeCnt} / ${deliveredCnt}</div></div>
        </div>

        <div class="card tight">
          <div class="row-between">
            <span class="bold teal" style="font-size:14px;">Print Queue Workload</span>
            <span class="pill pill-saving">${wl.units} ${wl.units === 1 ? "print" : "prints"} queued/printing</span>
          </div>
          <div class="workload-grid">
            <div class="workload-tile">
              <div class="wl-label">Filament Needed</div>
              <div class="wl-val">${formatGrams(wl.totalGrams)}</div>
              <div class="wl-sub">${formatSpool(wl.totalGrams)}</div>
            </div>
            <div class="workload-tile">
              <div class="wl-label">Est. Print Time</div>
              <div class="wl-val">${formatDuration(wl.totalMinutes)}</div>
              <div class="wl-sub">${wl.orderCount === 0 ? "Queue is clear" : `Across ${wl.orderCount} ${wl.orderCount === 1 ? "order" : "orders"}`}</div>
            </div>
          </div>
        </div>

        ${
          batches.length > 0
            ? `<div class="card tight">
                <div class="row-between">
                  <div>
                    <div class="bold teal" style="font-size:14px;">Batch Print Summary</div>
                    <div class="muted small">Queued &amp; printing grouped by item • tap to filter</div>
                  </div>
                  ${batchableCount > 0 ? `<span class="pill pill-saving">${batchableCount} batchable</span>` : ""}
                </div>
                <div class="chip-row" style="margin-top:8px;">
                  ${batches
                    .map((b) => {
                      const sel = state.orderSearch.trim().toLowerCase() === b.itemName.toLowerCase();
                      const cls = sel ? "selected" : b.totalUnits >= 2 ? "batchable" : "";
                      const sub = `${b.orderCount} ${b.orderCount === 1 ? "order" : "orders"}${
                        b.printingUnits > 0 && b.queuedUnits > 0 ? ` • ${b.printingUnits} printing` : ""
                      }`;
                      return `<button type="button" class="batch-chip ${cls}" data-batch="${esc(b.itemName)}">
                        <div class="bc-title">${b.totalUnits}× ${esc(b.itemName)}</div>
                        <div class="bc-sub">${esc(sub)}</div>
                      </button>`;
                    })
                    .join("")}
                </div>
              </div>`
            : ""
        }

        <div class="stack-sm">
          <div class="chip-row">
            ${
              pendingOrders.length > 0 || isPendingFilter
                ? `<button type="button" class="chip pending-chip ${isPendingFilter ? "active" : ""}" data-status-filter="PENDING_REVIEW">Pending (${pendingOrders.length})</button>`
                : ""
            }
            <button type="button" class="chip ${!state.orderStatusFilter ? "active" : ""}" data-status-filter="">All (${approvedOrders.length})</button>
            ${ACTIVE_STATUSES.map(
              (s) =>
                `<button type="button" class="chip ${state.orderStatusFilter === s ? "active" : ""}" data-status-filter="${s}">${s} (${approvedOrders.filter((o) => o.status === s).length})</button>`
            ).join("")}
          </div>
          <div class="input-wrap">
            <input id="ordersSearch" class="input with-clear" type="search" placeholder="Search active orders…" value="${esc(state.orderSearch)}" />
            ${state.orderSearch ? `<button type="button" class="clear-btn" id="clearOrdersSearch">×</button>` : ""}
          </div>
          <div class="row-between">
            <span class="muted small">Tap any step to update status • Tap price to edit</span>
            ${
              state.orders.some((o) => o.rowNumber >= 0)
                ? `<button type="button" class="btn-text small bold" id="toggleSelectModeBtn">${state.isSelectionMode ? "Done" : "Select"}</button>`
                : ""
            }
          </div>
          ${
            flaggedTests.length > 0 && !state.isSelectionMode
              ? `<div class="warning-banner">
                  <span>⚠ ${flaggedTests.length} flagged ${flaggedTests.length === 1 ? "order" : "orders"} (test or missing name)</span>
                  <button type="button" class="btn-text small bold" id="reviewTestOrdersBtn" style="color:var(--orange-dark);">Review</button>
                </div>`
              : ""
          }
          ${
            state.isSelectionMode
              ? `<div class="bulk-bar">
                  <button type="button" class="btn-text small bold" id="selectAllVisibleBtn">${allVisibleSelected ? "Clear" : "Select All"}</button>
                  <button type="button" class="btn btn-danger btn-sm" id="bulkDeleteBtn" ${selectedRecords.length === 0 ? "disabled" : ""}>Delete (${selectedRecords.length})</button>
                </div>`
              : ""
          }
        </div>
    `;

    if (allVisible.length === 0) {
      html += `<div class="card empty-state">${isPendingFilter ? "No customer orders waiting for review." : "No active orders matching filter."}</div>`;
    } else {
      if (visiblePending.length > 0) {
        html += `<div class="group-header pending-review">PENDING REVIEW (${visiblePending.length})</div>`;
        visiblePending.forEach((o) => {
          const isPendingSave = o.rowNumber < 0;
          const cleanNote = displayOrderNote(o);
          const meta = [o.date, cleanNote].filter(Boolean).join(" • ");
          const item = findCatalogItem(o);
          const specs = [];
          if (item) {
            const g = parseGrams(item.grams) * o.qty;
            const m = parseDurationMinutes(item.time) * o.qty;
            if (g > 0) specs.push(formatGrams(g));
            if (m > 0) specs.push(formatDuration(m));
          }
          const isChecked = state.selectedRows.has(o.rowNumber);
          const cardCls = `card pending-review${isChecked ? " selected-order" : ""}`;
          const resolvedPhoto = resolveOrderPhotoUrl(o);
          const isCustom = isCustomRequestOrder(o);
          const waDigits = extractWhatsAppDigits(o);
          html += `
            <div class="${cardCls}${isCustom ? " custom-clickable" : ""}" ${isCustom ? `data-review-custom-row="${o.rowNumber}" data-review-pending="1"` : ""}>
              <div class="row">
                ${
                  state.isSelectionMode
                    ? `<input type="checkbox" class="order-check" data-select-row="${o.rowNumber}" ${isChecked ? "checked" : ""} ${isPendingSave ? "disabled" : ""} />`
                    : ""
                }
                ${
                  isCustom
                    ? `<button type="button" class="order-thumb-btn" data-review-custom-row="${o.rowNumber}" data-review-pending="1" aria-label="Review ${esc(o.name)}">${thumbHtml(resolvedPhoto, o.category, o.name)}</button>`
                    : safeUrl(resolvedPhoto)
                    ? `<button type="button" class="order-thumb-btn" data-view-photo-row="${o.rowNumber}" aria-label="View photo for ${esc(o.name)}">${thumbHtml(resolvedPhoto, o.category, o.name)}</button>`
                    : thumbHtml(resolvedPhoto, o.category, o.name)
                }
                <div class="flex-1" style="min-width:0;">
                  <div class="row" style="gap:6px;align-items:baseline;">
                    <span class="bold" style="font-size:15px;">${esc(o.name)}</span>
                    <span class="muted bold small">×${o.qty}</span>
                  </div>
                  <div class="badge-wrap-row">
                    <span class="pill pill-new">NEW</span>
                    ${isCustom ? `<span class="pill pill-custom">CUSTOM</span>` : ""}
                    ${isPendingSave ? `<span class="pill pill-saving">Saving…</span>` : ""}
                  </div>
                  ${meta ? `<div class="muted small" style="margin-top:3px;">${esc(meta)}</div>` : ""}
                  ${specs.length ? `<div class="small bold teal" style="margin-top:2px;">${esc(specs.join(" • "))}</div>` : ""}
                </div>
                <button type="button" class="price-pill notranslate" translate="no" data-edit-row="${o.rowNumber}">${money(o.price)}</button>
              </div>
              ${
                isCustom || waDigits
                  ? `<div class="order-action-chips" style="margin-top:10px;">
                      ${isCustom ? `<button type="button" class="order-chip-btn order-chip-review" data-review-custom-row="${o.rowNumber}" data-review-pending="1">👁 Review Request</button>` : ""}
                      ${waDigits ? `<a class="order-chip-btn order-chip-wa" href="https://wa.me/${esc(waDigits)}" target="_blank" rel="noopener noreferrer">💬 WhatsApp</a>` : ""}
                    </div>`
                  : ""
              }
              <div class="row-between" style="margin-top:12px;gap:8px;">
                <button type="button" class="btn btn-danger btn-sm" data-del-row="${o.rowNumber}" ${isPendingSave ? "disabled" : ""}>Delete</button>
                <button type="button" class="btn btn-approve btn-sm" data-approve-row="${o.rowNumber}" ${isPendingSave ? "disabled" : ""}>Approve → Queue</button>
              </div>
            </div>`;
        });
      }

      for (const [status, list] of groups.entries()) {
        if (!state.orderStatusFilter) {
          html += `<div class="group-header">${status.toUpperCase()} (${list.length})</div>`;
        }
        list.forEach((o) => {
          const isPending = o.rowNumber < 0;
          const next = NEXT_STATUS[o.status];
          const curIdx = STATUS_LIST.indexOf(o.status);
          const item = (o.status === "Queued" || o.status === "Printing") ? findCatalogItem(o) : null;
          const specs = [];
          if (item) {
            const g = parseGrams(item.grams) * o.qty;
            const m = parseDurationMinutes(item.time) * o.qty;
            if (g > 0) specs.push(formatGrams(g));
            if (m > 0) specs.push(formatDuration(m));
          }
          const cleanNote = displayOrderNote(o);
          const meta = [o.date, cleanNote].filter(Boolean).join(" • ");

          const isTestFlag = looksLikeTestOrder(o);
          const isNoNameFlag = isMissingNameOrder(o);
          const isFlagged = isTestFlag || isNoNameFlag;
          const isChecked = state.selectedRows.has(o.rowNumber);
          const cardCls = `card${isChecked ? " selected-order" : isFlagged ? " flagged-test" : ""}`;
          const resolvedPhoto = resolveOrderPhotoUrl(o);
          const isCustom = isCustomRequestOrder(o);
          const waDigits = extractWhatsAppDigits(o);
          html += `
            <div class="${cardCls}${isCustom ? " custom-clickable" : ""}" ${isCustom ? `data-review-custom-row="${o.rowNumber}" data-review-pending="0"` : ""}>
              <div class="row">
                ${
                  state.isSelectionMode
                    ? `<input type="checkbox" class="order-check" data-select-row="${o.rowNumber}" ${isChecked ? "checked" : ""} ${isPending ? "disabled" : ""} />`
                    : ""
                }
                ${
                  isCustom
                    ? `<button type="button" class="order-thumb-btn" data-review-custom-row="${o.rowNumber}" data-review-pending="0" aria-label="Review ${esc(o.name)}">${thumbHtml(resolvedPhoto, o.category, o.name)}</button>`
                    : safeUrl(resolvedPhoto)
                    ? `<button type="button" class="order-thumb-btn" data-view-photo-row="${o.rowNumber}" aria-label="View photo for ${esc(o.name)}">${thumbHtml(resolvedPhoto, o.category, o.name)}</button>`
                    : thumbHtml(resolvedPhoto, o.category, o.name)
                }
                <div class="flex-1" style="min-width:0;">
                  <div class="row" style="gap:6px;align-items:baseline;">
                    <span class="bold" style="font-size:15px;">${esc(o.name)}</span>
                    <span class="muted bold small">×${o.qty}</span>
                  </div>
                  ${
                    isCustom || isTestFlag || isNoNameFlag || isPending
                      ? `<div class="badge-wrap-row">
                          ${isCustom ? `<span class="pill pill-custom">CUSTOM</span>` : ""}
                          ${isTestFlag ? `<span class="pill pill-test">TEST?</span>` : isNoNameFlag ? `<span class="pill pill-test">NO NAME?</span>` : ""}
                          ${isPending ? `<span class="pill pill-saving">Saving…</span>` : ""}
                        </div>`
                      : ""
                  }
                  ${meta ? `<div class="muted small" style="margin-top:3px;">${esc(meta)}</div>` : ""}
                  ${specs.length ? `<div class="small bold teal" style="margin-top:2px;">${esc(specs.join(" • "))}</div>` : ""}
                </div>
                <button type="button" class="price-pill notranslate" translate="no" data-edit-row="${o.rowNumber}">${money(o.price)}</button>
                <button type="button" class="delete-icon-btn" data-del-row="${o.rowNumber}" aria-label="Delete order">🗑</button>
              </div>
              ${
                isCustom || waDigits
                  ? `<div class="order-action-chips" style="margin-top:10px;">
                      ${isCustom ? `<button type="button" class="order-chip-btn order-chip-review" data-review-custom-row="${o.rowNumber}" data-review-pending="0">👁 Review Request</button>` : ""}
                      ${waDigits ? `<a class="order-chip-btn order-chip-wa" href="https://wa.me/${esc(waDigits)}" target="_blank" rel="noopener noreferrer">💬 WhatsApp</a>` : ""}
                    </div>`
                  : ""
              }

              <div class="stepper">
                ${STATUS_LIST.map((step, i) => {
                  const done = i < curIdx;
                  const current = i === curIdx;
                  const dotStyle = current
                    ? `background:${STATUS_COLOR[step]};border-color:${STATUS_COLOR[step]};`
                    : "";
                  return `
                    <button type="button" class="step-btn" data-step-row="${o.rowNumber}" data-step-val="${step}">
                      <div class="step-track">
                        ${i > 0 ? `<span class="step-line left ${i <= curIdx ? "done" : ""}"></span>` : ""}
                        ${i < 4 ? `<span class="step-line right ${i < curIdx ? "done" : ""}"></span>` : ""}
                        <span class="step-dot ${done ? "done" : ""} ${current ? "current" : ""}" style="${dotStyle}">
                          ${done ? "✓" : current ? "•" : i + 1}
                        </span>
                      </div>
                      <span class="step-label ${current ? "current" : done ? "done" : ""}">${step}</span>
                    </button>`;
                }).join("")}
              </div>

              ${
                next
                  ? `<div class="row-between" style="margin-top:10px;">
                      <span class="pill pill-${o.status.toLowerCase()}">${o.status}</span>
                      <button type="button" class="btn btn-sm" data-step-row="${o.rowNumber}" data-step-val="${next}" ${isPending ? "disabled" : ""} style="background:${STATUS_COLOR[next]};color:#fff;">
                        ${isPending ? "Saving…" : next === "Paid" ? "Mark Paid ✓" : `Next: ${next} →`}
                      </button>
                    </div>`
                  : ""
              }
            </div>`;
        });
      }
    }

    html += `</div>`;
    mainContent.innerHTML = html;

    // Bind events
    const findOrder = (r) => state.orders.find((o) => o.rowNumber === Number(r));

    mainContent.querySelectorAll("[data-batch]").forEach((btn) => {
      btn.onclick = () => {
        const name = btn.dataset.batch;
        state.orderSearch = state.orderSearch.trim().toLowerCase() === name.toLowerCase() ? "" : name;
        render();
      };
    });

    mainContent.querySelectorAll("[data-status-filter]").forEach((btn) => {
      btn.onclick = () => { state.orderStatusFilter = btn.dataset.statusFilter || null; render(); };
    });

    mainContent.querySelectorAll("[data-view-photo-row]").forEach((btn) => {
      btn.onclick = (e) => {
        e.stopPropagation();
        const o = findOrder(btn.dataset.viewPhotoRow);
        if (!o) return;
        const url = resolveOrderPhotoUrl(o);
        if (!safeUrl(url)) return;
        openOrderPhotoOverlay(url, o.name, displayOrderNote(o));
      };
    });

    mainContent.querySelectorAll("[data-review-custom-row]").forEach((el) => {
      el.onclick = (e) => {
        if (e.target.closest("button[data-edit-row], button[data-del-row], button[data-approve-row], button[data-step-row], input[data-select-row], a.order-chip-wa")) {
          return;
        }
        e.stopPropagation();
        const o = findOrder(el.dataset.reviewCustomRow);
        if (!o) return;
        openCustomRequestReviewModal(o, el.dataset.reviewPending === "1");
      };
    });

    mainContent.querySelectorAll("[data-approve-row]").forEach((btn) => {
      btn.onclick = () => {
        const o = findOrder(btn.dataset.approveRow);
        if (!o) return;
        state.approvedFingerprints.add(approvalFingerprint(o));
        saveApprovedOrders(state.approvedFingerprints);
        if (
          state.orderStatusFilter === "PENDING_REVIEW" &&
          !state.orders.some((ord) => isOrderPendingReview(ord))
        ) {
          state.orderStatusFilter = null;
        }
        showToast(`Approved "${o.name}" → moved to Queued!`);
        render();
      };
    });

    const os = document.getElementById("ordersSearch");
    if (os) {
      os.oninput = (e) => {
        state.orderSearch = e.target.value;
        const pos = os.selectionStart;
        render();
        const next = document.getElementById("ordersSearch");
        if (next) { next.focus(); next.setSelectionRange(pos, pos); }
      };
    }
    const clrOs = document.getElementById("clearOrdersSearch");
    if (clrOs) clrOs.onclick = () => { state.orderSearch = ""; render(); };

    const toggleSelBtn = document.getElementById("toggleSelectModeBtn");
    if (toggleSelBtn) {
      toggleSelBtn.onclick = () => {
        state.isSelectionMode = !state.isSelectionMode;
        if (!state.isSelectionMode) state.selectedRows = new Set();
        render();
      };
    }

    const reviewTestBtn = document.getElementById("reviewTestOrdersBtn");
    if (reviewTestBtn) {
      reviewTestBtn.onclick = () => {
        state.isSelectionMode = true;
        state.selectedRows = new Set(flaggedTests.map((o) => o.rowNumber));
        render();
      };
    }

    const selectAllBtn = document.getElementById("selectAllVisibleBtn");
    if (selectAllBtn) {
      selectAllBtn.onclick = () => {
        const next = new Set(state.selectedRows);
        if (allVisibleSelected) {
          visibleSavedIds.forEach((id) => next.delete(id));
        } else {
          visibleSavedIds.forEach((id) => next.add(id));
        }
        state.selectedRows = next;
        render();
      };
    }

    const bulkDelBtn = document.getElementById("bulkDeleteBtn");
    if (bulkDelBtn) {
      bulkDelBtn.onclick = () => {
        if (selectedRecords.length === 0) return;
        const count = selectedRecords.length;
        const preview = selectedRecords.slice(0, 4).map((o) => o.name).join(", ");
        const suffix = count > 4 ? ` and ${count - 4} more` : "";
        openModal(
          `<h2>Delete Selected Orders?</h2>
           <p class="muted small">Delete ${count} selected ${count === 1 ? "order" : "orders"} (${esc(preview)}${esc(suffix)}) from Google Sheet? This cannot be undone.</p>
           <div class="modal-actions">
             <button type="button" class="btn btn-text" id="mCancel">Cancel</button>
             <button type="button" class="btn btn-danger" id="mBulkDel">Delete (${count})</button>
           </div>`,
          (card) => {
            card.querySelector("#mCancel").onclick = closeModal;
            card.querySelector("#mBulkDel").onclick = () => {
              closeModal();
              deleteActiveOrders(selectedRecords);
            };
          }
        );
      };
    }

    mainContent.querySelectorAll("[data-select-row]").forEach((cb) => {
      cb.onchange = () => {
        const r = Number(cb.dataset.selectRow);
        const next = new Set(state.selectedRows);
        if (cb.checked) next.add(r);
        else next.delete(r);
        state.selectedRows = next;
        render();
      };
    });

    mainContent.querySelectorAll("[data-step-row]").forEach((btn) => {
      btn.onclick = () => {
        const o = findOrder(btn.dataset.stepRow);
        if (o) handleStepTap(o, btn.dataset.stepVal);
      };
    });

    mainContent.querySelectorAll("[data-edit-row]").forEach((btn) => {
      btn.onclick = () => {
        const o = findOrder(btn.dataset.editRow);
        if (!o) return;
        if (o.rowNumber < 0) { showToast("Still saving order…"); return; }
        openModal(
          `<h2>Edit Order Total</h2>
           <p class="muted small">Edit total price for "${esc(o.name)}" (×${o.qty}):</p>
           <input id="editPriceDraft" class="input" type="number" step="0.01" min="0" inputmode="decimal" value="${o.price.toFixed(2)}" />
           <div class="modal-actions">
             <button type="button" class="btn btn-text" id="mCancel">Cancel</button>
             <button type="button" class="btn btn-primary" id="mSave">Save</button>
           </div>`,
          (card) => {
            card.querySelector("#mCancel").onclick = closeModal;
            card.querySelector("#mSave").onclick = () => {
              const p = parseFloat(card.querySelector("#editPriceDraft").value);
              if (Number.isFinite(p) && p >= 0) {
                closeModal();
                updateOrderPrice(o, p);
              }
            };
          }
        );
      };
    });

    mainContent.querySelectorAll("[data-del-row]").forEach((btn) => {
      btn.onclick = () => {
        const o = findOrder(btn.dataset.delRow);
        if (!o) return;
        if (o.rowNumber < 0) { showToast("Still saving order…"); return; }
        openModal(
          `<h2>Delete Active Order?</h2>
           <p class="muted small">Delete active order for "${esc(o.name)}"? This cannot be undone.</p>
           <div class="modal-actions">
             <button type="button" class="btn btn-text" id="mCancel">Cancel</button>
             <button type="button" class="btn btn-danger" id="mDel">Delete</button>
           </div>`,
          (card) => {
            card.querySelector("#mCancel").onclick = closeModal;
            card.querySelector("#mDel").onclick = () => { closeModal(); deleteActiveOrder(o); };
          }
        );
      };
    });
  }

  function renderPastSales() {
    const units = state.pastSales.reduce((s, o) => s + o.qty, 0);
    const rev = state.pastSales.reduce((s, o) => s + o.price, 0);
    const q = state.pastSearch.trim().toLowerCase();
    const visible = state.pastSales.filter(
      (s) =>
        !q ||
        s.name.toLowerCase().includes(q) ||
        displayOrderNote(s).toLowerCase().includes(q) ||
        s.paidDate.toLowerCase().includes(q) ||
        s.date.toLowerCase().includes(q)
    );

    mainContent.innerHTML = `
      <div class="stack-md">
        <div class="kpi-row">
          <div class="kpi-card"><div class="kpi-label">Completed</div><div class="kpi-value">${state.pastSales.length}</div></div>
          <div class="kpi-card"><div class="kpi-label">Units Sold</div><div class="kpi-value">${units}</div></div>
          <div class="kpi-card"><div class="kpi-label">Paid Rev</div><div class="kpi-value green notranslate" translate="no">${money(rev)}</div></div>
        </div>
        <div class="input-wrap">
          <input id="pastSearch" class="input with-clear" type="search" placeholder="Search item, note, or date…" value="${esc(state.pastSearch)}" />
          ${state.pastSearch ? `<button type="button" class="clear-btn" id="clearPastSearch">×</button>` : ""}
        </div>
        ${
          visible.length === 0
            ? `<div class="card empty-state">No completed paid sales yet.</div>`
            : visible
                .map(
                  (s) => `
                <div class="card">
                  <div class="row">
                    ${thumbHtml(resolveOrderPhotoUrl(s), s.category, s.name)}
                    <div class="flex-1">
                      <div class="bold">${esc(s.name)} <span class="muted small">×${s.qty}</span></div>
                      ${displayOrderNote(s) ? `<div class="muted small">${esc(displayOrderNote(s))}</div>` : ""}
                    </div>
                    <div class="bold green notranslate" translate="no" style="font-size:16px;">${money(s.price)}</div>
                  </div>
                  <div class="row-between" style="margin-top:10px;">
                    <div>
                      <span class="pill pill-paid">Paid ${esc(s.paidDate || "—")}${s.rowNumber < 0 ? " • Saving…" : ""}</span>
                      ${s.date ? `<div class="muted small" style="margin-top:3px;">Ordered ${esc(s.date)}</div>` : ""}
                    </div>
                    <div class="row">
                      <button type="button" class="btn btn-outline btn-sm" data-reopen="${s.rowNumber}">↺ Reopen</button>
                      <button type="button" class="delete-icon-btn" data-del-past="${s.rowNumber}" aria-label="Delete past sale">🗑</button>
                    </div>
                  </div>
                </div>`
                )
                .join("")
        }
      </div>
    `;

    const ps = document.getElementById("pastSearch");
    if (ps) {
      ps.oninput = (e) => {
        state.pastSearch = e.target.value;
        const pos = ps.selectionStart;
        render();
        const next = document.getElementById("pastSearch");
        if (next) { next.focus(); next.setSelectionRange(pos, pos); }
      };
    }
    const clr = document.getElementById("clearPastSearch");
    if (clr) clr.onclick = () => { state.pastSearch = ""; render(); };

    const findSale = (r) => state.pastSales.find((s) => s.rowNumber === Number(r));
    mainContent.querySelectorAll("[data-reopen]").forEach((btn) => {
      btn.onclick = () => {
        const s = findSale(btn.dataset.reopen);
        if (s) reopenPastSale(s);
      };
    });
    mainContent.querySelectorAll("[data-del-past]").forEach((btn) => {
      btn.onclick = () => {
        const s = findSale(btn.dataset.delPast);
        if (!s) return;
        openModal(
          `<h2>Delete Past Sale?</h2>
           <p class="muted small">Remove "${esc(s.name)}" from Past Sales permanently?</p>
           <div class="modal-actions">
             <button type="button" class="btn btn-text" id="mCancel">Cancel</button>
             <button type="button" class="btn btn-danger" id="mDel">Delete</button>
           </div>`,
          (card) => {
            card.querySelector("#mCancel").onclick = closeModal;
            card.querySelector("#mDel").onclick = () => { closeModal(); deletePastSale(s); };
          }
        );
      };
    });
  }

  function openCategoryOrderSheet() {
    const initialCategories = getCategories().filter((c) => c !== "All");
    if (initialCategories.length < 2) {
      showToast("Need at least 2 categories to reorder.");
      return;
    }
    const counts = new Map();
    state.items.forEach((it) => {
      counts.set(it.category, (counts.get(it.category) || 0) + 1);
    });
    const sheetDefault = [];
    const seenDefault = new Set();
    state.items
      .slice()
      .sort((a, b) => (a.rowNumber || 0) - (b.rowNumber || 0))
      .forEach((it) => {
        if (it.category && !seenDefault.has(it.category)) {
          seenDefault.add(it.category);
          sheetDefault.push(it.category);
        }
      });

    let draft = initialCategories.slice();
    let isSaving = false;

    const renderSheet = (el) => {
      const hasChanges = draft.join("||") !== initialCategories.join("||");
      el.innerHTML = `
        <div class="cat-order-sheet">
          <div class="cat-order-header">
            <div class="cat-order-icon" aria-hidden="true">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 15l5 5 5-5"/><path d="M7 9l5-5 5 5"/></svg>
            </div>
            <div style="flex:1;min-width:0;">
              <h3 style="margin:0;font-size:18px;">Category Order</h3>
              <p class="muted small" style="margin:2px 0 0;">Move whole categories up, down, or to the end. Customers on Android and web will see this exact order.</p>
            </div>
          </div>
          <div class="cat-order-list">
            ${draft
              .map((cat, idx) => {
                const count = counts.get(cat) || 0;
                const upDisabled = idx === 0 || isSaving ? "disabled" : "";
                const downDisabled = idx === draft.length - 1 || isSaving ? "disabled" : "";
                return `
                <div class="cat-order-row">
                  <span class="cat-order-pos ${idx === 0 ? "first" : ""}">${idx + 1}</span>
                  <div class="cat-order-meta">
                    <div class="cat-order-name">${esc(categoryEmoji(cat))} ${esc(cat)}</div>
                    <div class="muted" style="font-size:11px;">${count} item${count === 1 ? "" : "s"}</div>
                  </div>
                  <div class="cat-order-actions">
                    <button type="button" class="cat-order-btn" data-cat-up="${idx}" aria-label="Move ${esc(cat)} up" ${upDisabled}>▲</button>
                    <button type="button" class="cat-order-btn" data-cat-down="${idx}" aria-label="Move ${esc(cat)} down" ${downDisabled}>▼</button>
                    <button type="button" class="cat-order-btn" data-cat-bottom="${idx}" aria-label="Move ${esc(cat)} to bottom" title="Move to bottom" ${downDisabled}>⤓</button>
                  </div>
                </div>`;
              })
              .join("")}
          </div>
          <div class="cat-order-footer">
            <button type="button" class="btn btn-text" id="catOrderReset" ${isSaving ? "disabled" : ""}>↺ Sheet Order</button>
            <div style="display:flex;gap:8px;align-items:center;">
              <button type="button" class="btn btn-text" id="catOrderCancel" ${isSaving ? "disabled" : ""}>Cancel</button>
              <button type="button" class="btn btn-primary" id="catOrderSave" ${isSaving || !hasChanges ? "disabled" : ""}>${isSaving ? "Saving…" : "Save Order"}</button>
            </div>
          </div>
        </div>
      `;

      el.querySelectorAll("[data-cat-up]").forEach((btn) => {
        btn.onclick = () => {
          const i = Number(btn.dataset.catUp);
          if (i > 0) {
            const moved = draft.splice(i, 1)[0];
            draft.splice(i - 1, 0, moved);
            renderSheet(el);
          }
        };
      });
      el.querySelectorAll("[data-cat-down]").forEach((btn) => {
        btn.onclick = () => {
          const i = Number(btn.dataset.catDown);
          if (i < draft.length - 1) {
            const moved = draft.splice(i, 1)[0];
            draft.splice(i + 1, 0, moved);
            renderSheet(el);
          }
        };
      });
      el.querySelectorAll("[data-cat-bottom]").forEach((btn) => {
        btn.onclick = () => {
          const i = Number(btn.dataset.catBottom);
          if (i < draft.length - 1) {
            const moved = draft.splice(i, 1)[0];
            draft.push(moved);
            renderSheet(el);
          }
        };
      });
      const resetBtn = el.querySelector("#catOrderReset");
      if (resetBtn) {
        resetBtn.onclick = () => {
          draft = sheetDefault.slice();
          renderSheet(el);
        };
      }
      const cancelBtn = el.querySelector("#catOrderCancel");
      if (cancelBtn) cancelBtn.onclick = () => closeModal();

      const saveBtn = el.querySelector("#catOrderSave");
      if (saveBtn) {
        saveBtn.onclick = async () => {
          if (!sessionPassword) {
            showToast("Unlock Admin to save category order.");
            return;
          }
          isSaving = true;
          renderSheet(el);
          try {
            const res = await rpcCall("saveCategoryOrder", {
              password: sessionPassword,
              categoryOrder: cleanCategoryOrder(draft)
            });
            const savedOrder = Array.isArray(res?.categoryOrder)
              ? cleanCategoryOrder(res.categoryOrder)
              : cleanCategoryOrder(draft);
            const sortedItems = sortItemsByCategoryOrder(
              state.items.slice().sort((a, b) => (a.rowNumber || 0) - (b.rowNumber || 0)),
              savedOrder
            );
            state.categoryOrder = savedOrder;
            state.items = sortedItems;
            saveCategoryOrderCache(savedOrder);
            const updatedSnap = {
              items: sortedItems,
              orders: state.orders,
              pastSales: state.pastSales,
              categoryOrder: savedOrder,
              hasCategoryOrderField: true
            };
            lastServerSnapshot = updatedSnap;
            saveAdminCache(updatedSnap);
            closeModal();
            showToast("Category order saved!");
            render();
          } catch (e) {
            isSaving = false;
            renderSheet(el);
            const msg = String(e?.message || "");
            if (/unknown action|saveCategoryOrder/i.test(msg)) {
              showToast("Add saveCategoryOrder to your Apps Script and redeploy to save across all devices.");
            } else {
              showToast(`Could not save order: ${msg || "Check connection"}`);
            }
          }
        };
      }
    };

    modalBackdrop.classList.remove("lightbox-mode");
    modalBackdrop.classList.add("sheet-mode");
    modalCard.classList.remove("lightbox-card", "custom-req-modal");
    modalCard.classList.add("sheet-card");
    inspectedDbRowNumber = null;
    renderSheet(modalCard);
    modalBackdrop.classList.remove("hidden");
  }

  function openCatalogItemEditorSheet(existingItem = null) {
    const isEdit = Boolean(existingItem);
    const existingCats = getCategories().filter((c) => c !== "All");
    const defaultCat = existingItem?.category || (state.dbCategory !== "All" ? state.dbCategory : "");
    let isSaving = false;
    let confirmDelete = false;
    let formError = "";

    const draft = {
      name: existingItem?.name || "",
      category: defaultCat,
      size: existingItem?.size || "",
      grams: existingItem?.grams || "",
      time: existingItem?.time || "",
      cost: existingItem && existingItem.cost > 0 ? String(existingItem.cost) : "",
      price: existingItem && existingItem.price > 0 ? String(existingItem.price) : "",
      amigo: existingItem && existingItem.amigo > 0 ? String(existingItem.amigo) : "",
      regular: existingItem && existingItem.regular > 0 ? String(existingItem.regular) : ""
    };

    const profitPreviewHtml = () => {
      const c = Math.max(0, num(draft.cost));
      const p = Math.max(0, num(draft.price));
      if (p <= 0) {
        return `<div class="cat-edit-profit-bar neutral" id="catEditProfitBar"><span>Sale Profit Preview</span><span>Enter sale price</span></div>`;
      }
      const profit = p - c;
      const pct = Math.round((profit / p) * 100);
      const cls = profit < 0 ? "loss" : "";
      const label = profit < 0 ? `Loss: -${money(Math.abs(profit))} (${pct}%)` : `Profit: +${money(profit)} (${pct}%)`;
      return `<div class="cat-edit-profit-bar ${cls}" id="catEditProfitBar"><span>Sale Margin</span><span class="notranslate" translate="no">${label}</span></div>`;
    };

    const renderEditor = (el) => {
      el.innerHTML = `
        <div class="sheet-handle"></div>
        <div class="row-between" style="align-items:center;margin-bottom:10px;">
          <div>
            <h2 style="font-size:20px;color:var(--teal);margin:0;">${isEdit ? "Edit Catalog Item" : "New Catalog Item"}</h2>
            <div class="muted small">${isEdit ? `Row #${existingItem.rowNumber} in Google Sheet` : "Adds directly to your Database tab"}</div>
          </div>
          <button type="button" class="sheet-close-btn" id="catEditCloseBtn" aria-label="Close" ${isSaving ? "disabled" : ""}>×</button>
        </div>

        <form id="catEditForm" class="stack-sm">
          <div>
            <label class="field-label" for="catEditName">Item Name *</label>
            <input id="catEditName" class="input" type="text" placeholder="e.g. Gengar Chibi" value="${esc(draft.name)}" ${isSaving ? "disabled" : ""} />
          </div>

          <div>
            <label class="field-label" for="catEditCategory">Category *</label>
            <input id="catEditCategory" class="input" type="text" placeholder="e.g. Pokemon, Keychains, Holiday" value="${esc(draft.category)}" ${isSaving ? "disabled" : ""} />
            ${
              existingCats.length > 0
                ? `<div class="chip-row" style="margin-top:6px;">
                    ${existingCats
                      .map(
                        (c) => `<button type="button" class="chip ${draft.category.trim().toLowerCase() === c.toLowerCase() ? "active" : ""}" data-pick-cat="${esc(c)}" ${isSaving ? "disabled" : ""}>${esc(c)}</button>`
                      )
                      .join("")}
                  </div>`
                : ""
            }
          </div>

          <div class="cat-edit-grid-3">
            <div>
              <label class="field-label" for="catEditSize">Size</label>
              <input id="catEditSize" class="input" type="text" placeholder="8cm" value="${esc(draft.size)}" ${isSaving ? "disabled" : ""} />
            </div>
            <div>
              <label class="field-label" for="catEditGrams">Grams</label>
              <input id="catEditGrams" class="input" type="text" placeholder="45g" value="${esc(draft.grams)}" ${isSaving ? "disabled" : ""} />
            </div>
            <div>
              <label class="field-label" for="catEditTime">Print Time</label>
              <input id="catEditTime" class="input" type="text" placeholder="2h 30m" value="${esc(draft.time)}" ${isSaving ? "disabled" : ""} />
            </div>
          </div>

          <div class="cat-edit-grid-2">
            <div>
              <label class="field-label" for="catEditCost">Your Cost ($)</label>
              <input id="catEditCost" class="input" type="number" step="0.01" min="0" inputmode="decimal" placeholder="0.00" value="${esc(draft.cost)}" ${isSaving ? "disabled" : ""} />
            </div>
            <div>
              <label class="field-label" for="catEditPrice">Sale Price ($)</label>
              <input id="catEditPrice" class="input" type="number" step="0.01" min="0" inputmode="decimal" placeholder="0.00" value="${esc(draft.price)}" ${isSaving ? "disabled" : ""} />
            </div>
            <div>
              <label class="field-label" for="catEditAmigo">Amigo ($)</label>
              <input id="catEditAmigo" class="input" type="number" step="0.01" min="0" inputmode="decimal" placeholder="0.00" value="${esc(draft.amigo)}" ${isSaving ? "disabled" : ""} />
            </div>
            <div>
              <label class="field-label" for="catEditRegular">Regular ($)</label>
              <input id="catEditRegular" class="input" type="number" step="0.01" min="0" inputmode="decimal" placeholder="0.00" value="${esc(draft.regular)}" ${isSaving ? "disabled" : ""} />
            </div>
          </div>

          ${profitPreviewHtml()}

          ${formError ? `<div class="field-error">${esc(formError)}</div>` : ""}

          ${
            isEdit && confirmDelete
              ? `<div class="card tight" style="background:var(--danger-bg);border-color:rgba(198,40,40,0.3);">
                   <div class="bold small" style="color:var(--danger);">Delete "${esc(existingItem.name)}" from Google Sheet?</div>
                   <div class="muted small" style="margin-top:2px;">This removes the catalog row permanently. Existing orders are untouched.</div>
                   <div class="row" style="margin-top:8px;">
                     <button type="button" class="btn btn-outline btn-sm flex-1" id="catDelCancelBtn" ${isSaving ? "disabled" : ""}>Cancel</button>
                     <button type="button" class="btn btn-danger btn-sm flex-1" id="catDelConfirmBtn" ${isSaving ? "disabled" : ""}>${isSaving ? "Deleting…" : "Confirm Delete"}</button>
                   </div>
                 </div>`
              : ""
          }

          <div class="cat-edit-footer">
            ${
              isEdit && !confirmDelete
                ? `<button type="button" class="btn btn-danger btn-sm" id="catEditDeleteBtn" ${isSaving ? "disabled" : ""}>Delete</button>`
                : ""
            }
            <button type="button" class="btn btn-outline" id="catEditCancelBtn" ${isSaving ? "disabled" : ""}>Cancel</button>
            <button type="submit" class="btn btn-primary flex-1" id="catEditSaveBtn" ${isSaving ? "disabled" : ""}>
              ${isSaving ? "Saving…" : isEdit ? "Save Changes" : "Add to Catalog"}
            </button>
          </div>
        </form>
      `;

      const closeBtn = el.querySelector("#catEditCloseBtn");
      const cancelBtn = el.querySelector("#catEditCancelBtn");
      if (closeBtn) closeBtn.onclick = () => { if (!isSaving) closeModal(); };
      if (cancelBtn) cancelBtn.onclick = () => { if (!isSaving) closeModal(); };

      const bindField = (id, key, refreshProfit = false) => {
        const input = el.querySelector(`#${id}`);
        if (!input) return;
        input.oninput = (e) => {
          draft[key] = e.target.value;
          if (formError && draft.name.trim()) {
            formError = "";
            const errEl = el.querySelector(".field-error");
            if (errEl) errEl.remove();
          }
          if (refreshProfit) {
            const bar = el.querySelector("#catEditProfitBar");
            if (bar) bar.outerHTML = profitPreviewHtml();
          }
        };
      };
      bindField("catEditName", "name");
      bindField("catEditCategory", "category");
      bindField("catEditSize", "size");
      bindField("catEditGrams", "grams");
      bindField("catEditTime", "time");
      bindField("catEditCost", "cost", true);
      bindField("catEditPrice", "price", true);
      bindField("catEditAmigo", "amigo");
      bindField("catEditRegular", "regular");

      el.querySelectorAll("[data-pick-cat]").forEach((chip) => {
        chip.onclick = () => {
          draft.category = chip.dataset.pickCat || "";
          const catInput = el.querySelector("#catEditCategory");
          if (catInput) catInput.value = draft.category;
          el.querySelectorAll("[data-pick-cat]").forEach((c) => {
            c.classList.toggle("active", (c.dataset.pickCat || "").toLowerCase() === draft.category.toLowerCase());
          });
        };
      });

      const delBtn = el.querySelector("#catEditDeleteBtn");
      if (delBtn) {
        delBtn.onclick = () => {
          confirmDelete = true;
          renderEditor(el);
        };
      }
      const delCancelBtn = el.querySelector("#catDelCancelBtn");
      if (delCancelBtn) {
        delCancelBtn.onclick = () => {
          confirmDelete = false;
          renderEditor(el);
        };
      }
      const delConfirmBtn = el.querySelector("#catDelConfirmBtn");
      if (delConfirmBtn && isEdit) {
        delConfirmBtn.onclick = async () => {
          if (isSaving) return;
          isSaving = true;
          formError = "";
          renderEditor(el);
          activeMutations += 1;
          updateSyncFlags();
          try {
            const res = await queueMutation(() =>
              rpcCall("deleteCatalogItem", {
                password: sessionPassword,
                rowNumber: existingItem.rowNumber,
                expectedName: existingItem.name
              })
            );
            const snap = normalizeSnapshot(res);
            const effectiveOrder = snap.hasCategoryOrderField ? snap.categoryOrder : state.categoryOrder;
            snap.items = sortItemsByCategoryOrder(snap.items, effectiveOrder);
            snap.categoryOrder = effectiveOrder;
            lastServerSnapshot = snap;
            saveAdminCache(snap);
            state.categoryOrder = effectiveOrder;
            state.items = snap.items;
            state.orders = snap.orders;
            state.pastSales = snap.pastSales;
            lastSyncMs = Date.now();
            closeModal();
            render();
            showToast(`Deleted "${existingItem.name}" from catalog`);
          } catch (err) {
            isSaving = false;
            const msg = String(err?.message || "");
            formError = /unknown action|deleteCatalogItem/i.test(msg)
              ? "Update & redeploy your Apps Script (Code.gs) as a New version to enable Delete."
              : msg || "Could not delete item.";
            renderEditor(el);
          } finally {
            activeMutations = Math.max(0, activeMutations - 1);
            updateSyncFlags();
          }
        };
      }

      const form = el.querySelector("#catEditForm");
      if (form) {
        form.onsubmit = async (e) => {
          e.preventDefault();
          if (isSaving) return;
          const cleanName = draft.name.trim();
          const cleanCat = draft.category.trim() || "General";
          if (!cleanName) {
            formError = "Please enter an item name.";
            renderEditor(el);
            return;
          }
          const payloadItem = {
            name: cleanName,
            category: cleanCat,
            size: draft.size.trim(),
            grams: draft.grams.trim(),
            time: draft.time.trim(),
            cost: Math.max(0, num(draft.cost)),
            amigo: Math.max(0, num(draft.amigo)),
            regular: Math.max(0, num(draft.regular)),
            price: Math.max(0, num(draft.price))
          };
          isSaving = true;
          formError = "";
          renderEditor(el);
          activeMutations += 1;
          updateSyncFlags();
          try {
            const action = isEdit ? "updateCatalogItem" : "addCatalogItem";
            const params = isEdit
              ? {
                  password: sessionPassword,
                  rowNumber: existingItem.rowNumber,
                  expectedName: existingItem.name,
                  item: payloadItem
                }
              : {
                  password: sessionPassword,
                  item: payloadItem
                };
            const res = await queueMutation(() => rpcCall(action, params));
            const snap = normalizeSnapshot(res);
            const effectiveOrder = snap.hasCategoryOrderField ? snap.categoryOrder : state.categoryOrder;
            snap.items = sortItemsByCategoryOrder(snap.items, effectiveOrder);
            snap.categoryOrder = effectiveOrder;
            lastServerSnapshot = snap;
            saveAdminCache(snap);
            state.categoryOrder = effectiveOrder;
            state.items = snap.items;
            state.orders = snap.orders;
            state.pastSales = snap.pastSales;
            lastSyncMs = Date.now();
            closeModal();
            render();
            showToast(isEdit ? `Updated "${cleanName}"!` : `Added "${cleanName}" to catalog!`);
          } catch (err) {
            isSaving = false;
            const msg = String(err?.message || "");
            formError = /unknown action|addCatalogItem|updateCatalogItem/i.test(msg)
              ? "Update & redeploy your Apps Script (Code.gs) as a New version to enable Catalog Add/Edit."
              : msg || "Could not save catalog item.";
            renderEditor(el);
          } finally {
            activeMutations = Math.max(0, activeMutations - 1);
            updateSyncFlags();
          }
        };
      }
    };

    modalBackdrop.classList.remove("lightbox-mode");
    modalBackdrop.classList.add("sheet-mode");
    modalCard.classList.remove("lightbox-card", "custom-req-modal");
    modalCard.classList.add("sheet-card");
    inspectedDbRowNumber = null;
    renderEditor(modalCard);
    modalBackdrop.classList.remove("hidden");
  }

  function renderDatabase() {
    const cats = getCategories();
    const reorderableCount = cats.filter((c) => c !== "All").length;
    const q = state.dbSearch.trim().toLowerCase();
    const visible = state.items.filter((it) => {
      const catOk = state.dbCategory === "All" || it.category === state.dbCategory;
      const qOk = !q || it.name.toLowerCase().includes(q) || it.category.toLowerCase().includes(q);
      return catOk && qOk;
    });

    mainContent.innerHTML = `
      <div class="stack-md">
        <div class="row-between" style="gap:8px;align-items:center;">
          <div style="flex:1;min-width:0;">
            <h2 style="font-size:20px;color:var(--teal);">Master Item Database</h2>
            <div class="muted small">${state.items.length} items synced from Google Sheet</div>
          </div>
          <div class="row" style="gap:6px;flex-shrink:0;">
            ${
              reorderableCount > 1
                ? `<button type="button" class="btn btn-outline btn-sm" id="reorderCategoriesBtn" style="min-height:42px;display:inline-flex;align-items:center;gap:4px;white-space:nowrap;">
                     <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 15l5 5 5-5"/><path d="M7 9l5-5 5 5"/></svg>
                     Order
                   </button>`
                : ""
            }
            <button type="button" class="btn btn-primary btn-sm" id="addCatalogItemBtn" style="min-height:42px;white-space:nowrap;">+ New</button>
          </div>
        </div>
        <div class="input-wrap">
          <input id="dbSearch" class="input with-clear" type="search" placeholder="Search items or categories…" value="${esc(state.dbSearch)}" />
          ${state.dbSearch ? `<button type="button" class="clear-btn" id="clearDbSearch">×</button>` : ""}
        </div>
        <div class="chip-row">
          ${cats.map((c) => `<button type="button" class="chip ${state.dbCategory === c ? "active" : ""}" data-dbcat="${esc(c)}">${esc(c)}</button>`).join("")}
        </div>
        ${
          visible.length === 0
            ? `<div class="card empty-state">No catalog items found.</div>`
            : visible
                .map(
                  (it, idx) => `
                <div class="card row db-item-card" data-inspect-idx="${idx}" role="button" tabindex="0">
                  ${thumbHtml(it.photoUrl, it.category, it.name)}
                  <div class="flex-1" style="min-width:0;">
                    <div class="bold">${esc(it.name)}</div>
                    <div class="muted small">${esc(it.category)} • ${money(it.price)}${it.grams ? ` • ${esc(it.grams)}` : ""}</div>
                    <div class="muted" style="font-size:11px;margin-top:2px;">Tap to edit or view breakdown</div>
                  </div>
                  <button type="button" class="btn btn-outline btn-sm" data-upload-idx="${idx}">Set Photo</button>
                  <span class="db-chevron" aria-hidden="true">›</span>
                </div>`
                )
                .join("")
        }
      </div>
    `;

    const addItemBtn = document.getElementById("addCatalogItemBtn");
    if (addItemBtn) addItemBtn.onclick = () => openCatalogItemEditorSheet(null);

    const reorderBtn = document.getElementById("reorderCategoriesBtn");
    if (reorderBtn) reorderBtn.onclick = () => openCategoryOrderSheet();

    const ds = document.getElementById("dbSearch");
    if (ds) {
      ds.oninput = (e) => {
        state.dbSearch = e.target.value;
        const pos = ds.selectionStart;
        render();
        const next = document.getElementById("dbSearch");
        if (next) { next.focus(); next.setSelectionRange(pos, pos); }
      };
    }
    const clr = document.getElementById("clearDbSearch");
    if (clr) clr.onclick = () => { state.dbSearch = ""; render(); };

    mainContent.querySelectorAll("[data-dbcat]").forEach((btn) => {
      btn.onclick = () => { state.dbCategory = btn.dataset.dbcat; render(); };
    });
    mainContent.querySelectorAll("[data-inspect-idx]").forEach((card) => {
      const openCard = () => openItemBreakdownSheet(visible[Number(card.dataset.inspectIdx)]);
      card.onclick = openCard;
      card.onkeydown = (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          openCard();
        }
      };
    });
    mainContent.querySelectorAll("[data-upload-idx]").forEach((btn) => {
      btn.onclick = (e) => {
        e.stopPropagation();
        uploadTargetItem = visible[Number(btn.dataset.uploadIdx)];
        suppressNextAutoLock = true;
        photoFileInput.click();
      };
    });
  }

  function renderStats() {
    const all = [...state.orders, ...state.pastSales];
    const totalRev = all.reduce((s, o) => s + o.price, 0);
    const totalProfit = all.reduce((s, o) => s + o.profit, 0);
    const totalCost = Math.max(0, totalRev - totalProfit);
    const paidRev = state.pastSales.reduce((s, o) => s + o.price, 0);
    const openRev = state.orders.reduce((s, o) => s + o.price, 0);

    let subHtml = "";
    if (state.statsSubTab === "CATEGORIES") {
      const byCat = new Map();
      all.forEach((o) => {
        const k = o.category || "Other";
        if (!byCat.has(k)) byCat.set(k, { category: k, qty: 0, rev: 0, profit: 0 });
        const b = byCat.get(k);
        b.qty += o.qty;
        b.rev += o.price;
        b.profit += o.profit;
      });
      const rows = Array.from(byCat.values()).sort((a, b) => b.rev - a.rev);
      const maxRev = Math.max(1, ...rows.map((r) => r.rev));
      subHtml = rows.length === 0
        ? `<div class="card empty-state">No sales data recorded yet.</div>`
        : rows
            .map(
              (r) => `
            <div class="card tight">
              <div class="row-between">
                <span class="bold">${categoryEmoji(r.category)} ${esc(r.category)}</span>
                <span class="muted small">${r.qty} sold</span>
              </div>
              <div class="rev-bar-bg"><div class="rev-bar-fill" style="width:${Math.max(5, Math.round((r.rev / maxRev) * 100))}%;"></div></div>
              <div class="row-between small bold">
                <span class="teal">Revenue: ${money(r.rev)}</span>
                <span class="green">Profit: ${money(r.profit)}</span>
              </div>
            </div>`
            )
            .join("");
    } else if (state.statsSubTab === "MARGINS") {
      const q = state.marginSearch.trim().toLowerCase();
      const filtered = state.items.filter(
        (it) => !q || it.name.toLowerCase().includes(q) || it.category.toLowerCase().includes(q)
      );
      subHtml = `
        <input id="marginSearch" class="input" type="search" placeholder="Search item prices &amp; margins…" value="${esc(state.marginSearch)}" />
        ${
          filtered.length === 0
            ? `<div class="card empty-state">No matching items.</div>`
            : filtered
                .map((it) => {
                  const prof = it.price - it.cost;
                  return `
                  <div class="card tight">
                    <div class="row-between">
                      <div class="flex-1"><div class="bold">${esc(it.name)}</div><div class="muted small">${esc(it.category)}</div></div>
                      <div class="bold ${prof >= 0 ? "green" : ""}" style="${prof < 0 ? "color:var(--danger);" : ""}">+${money(prof)}</div>
                    </div>
                    <div class="row-between small" style="margin-top:8px;">
                      <span>Cost: <b>${money(it.cost)}</b></span>
                      <span>Amigo: <b>${money(it.amigo)}</b></span>
                      <span>Reg: <b>${money(it.regular)}</b></span>
                      <span class="teal">Sale: <b>${money(it.price)}</b></span>
                    </div>
                  </div>`;
                })
                .join("")
        }
      `;
    } else if (state.statsSubTab === "SALES_LOG") {
      subHtml = all.length === 0
        ? `<div class="card empty-state">No active or past sales yet.</div>`
        : all
            .map(
              (o) => `
            <div class="card tight">
              <div class="row-between">
                <div class="flex-1"><div class="bold">${esc(o.name)} ×${o.qty}</div><div class="muted small">${esc(o.paidDate || o.date || "—")}</div></div>
                <span class="pill pill-${o.status.toLowerCase()}">${o.status}</span>
              </div>
              <div class="row-between small" style="margin-top:6px;">
                <span>Total: <b>${money(o.price)}</b></span>
                <span class="muted">Cost: ${money(Math.max(0, o.price - o.profit))}</span>
                <span class="green bold">Profit: ${money(o.profit)}</span>
              </div>
            </div>`
            )
            .join("");
    } else {
      subHtml = `
        <div class="card stack-md">
          <h3 style="font-size:18px;color:var(--teal);">Security &amp; Preferences</h3>
          <div class="switch-row">
            <div>
              <div class="bold">Auto-Lock Admin on Exit</div>
              <div class="muted small">Re-lock Admin automatically when switching apps or minimizing.</div>
            </div>
            <label class="switch">
              <input id="autoLockToggle" type="checkbox" ${state.autoLockOnExit ? "checked" : ""} />
              <span class="switch-slider"></span>
            </label>
          </div>
          <div class="divider"></div>
          <form id="changePwdForm" class="stack-sm">
            <label class="field-label" for="newAdminPwd">New Admin Password</label>
            <input id="newAdminPwd" class="input" type="password" placeholder="Enter new password" />
            <button type="submit" class="btn btn-primary btn-block">Update Password</button>
          </form>
          <div class="divider"></div>
          <div class="row">
            <button type="button" class="btn btn-outline flex-1" id="toCustomerBtn">Customer View</button>
            <button type="button" class="btn btn-orange flex-1" id="lockAdminBtn">Lock Admin</button>
          </div>
        </div>
      `;
    }

    mainContent.innerHTML = `
      <div class="stack-md">
        <div class="kpi-row two">
          <div class="kpi-card"><div class="kpi-label">Total Revenue</div><div class="kpi-value notranslate" translate="no">${money(totalRev)}</div></div>
          <div class="kpi-card"><div class="kpi-label">Print Cost</div><div class="kpi-value notranslate" translate="no">${money(totalCost)}</div></div>
          <div class="kpi-card"><div class="kpi-label">Net Profit</div><div class="kpi-value green notranslate" translate="no">${money(totalProfit)}</div></div>
          <div class="kpi-card"><div class="kpi-label">Paid / Open</div><div class="kpi-value notranslate" translate="no">${compactMoney(paidRev)} / ${compactMoney(openRev)}</div></div>
        </div>
        <div class="chip-row">
          ${[
            ["CATEGORIES", "Categories"],
            ["MARGINS", "Margins"],
            ["SALES_LOG", "Sales Log"],
            ["SECURITY", "Security"]
          ]
            .map(([k, lbl]) => `<button type="button" class="chip ${state.statsSubTab === k ? "active" : ""}" data-subtab="${k}">${lbl}</button>`)
            .join("")}
        </div>
        ${subHtml}
      </div>
    `;

    mainContent.querySelectorAll("[data-subtab]").forEach((btn) => {
      btn.onclick = () => { state.statsSubTab = btn.dataset.subtab; render(); };
    });
    const ms = document.getElementById("marginSearch");
    if (ms) {
      ms.oninput = (e) => {
        state.marginSearch = e.target.value;
        const pos = ms.selectionStart;
        render();
        const next = document.getElementById("marginSearch");
        if (next) { next.focus(); next.setSelectionRange(pos, pos); }
      };
    }
    const al = document.getElementById("autoLockToggle");
    if (al) {
      al.onchange = () => {
        state.autoLockOnExit = al.checked;
        localStorage.setItem(STORAGE_KEYS.autoLock, al.checked ? "1" : "0");
        showToast(al.checked ? "Auto-lock Admin on exit enabled" : "Auto-lock Admin on exit disabled");
      };
    }
    const cp = document.getElementById("changePwdForm");
    if (cp) {
      cp.onsubmit = async (e) => {
        e.preventDefault();
        const np = document.getElementById("newAdminPwd").value.trim();
        if (!np) return showToast("Enter a new password first.");
        isFetching = true;
        updateSyncFlags();
        try {
          await rpcCall("changeAdminPassword", { currentPassword: sessionPassword, newPassword: np });
          sessionPassword = np;
          localStorage.setItem(STORAGE_KEYS.pwdHash, await sha256(np));
          document.getElementById("newAdminPwd").value = "";
          showToast("Admin password updated!");
        } catch (err) {
          showToast(err.message || "Failed to update password");
        } finally {
          isFetching = false;
          updateSyncFlags();
        }
      };
    }
    const tc = document.getElementById("toCustomerBtn");
    if (tc) tc.onclick = () => { state.appMode = "CUSTOMER_ORDER"; state.isGalleryMode = true; state.customerViewTab = "GALLERY"; render(); };
    const la = document.getElementById("lockAdminBtn");
    if (la) la.onclick = () => lockAdmin(true);
  }

  function render() {
    const isAdmin = state.appMode === "ADMIN_DASHBOARD";
    const isLock = state.appMode === "ADMIN_LOCK";
    const showOrderView = state.appMode === "CUSTOMER_ORDER" || (isAdmin && state.activeTab === "NEW_ORDER");
    const showFloatingCart =
      showOrderView &&
      state.isGalleryMode &&
      (isAdmin || state.customerViewTab === "GALLERY") &&
      state.cart.length > 0;

    headerTitle.textContent = state.appMode === "CUSTOMER_ORDER" ? "Crea3D — Order" : "Crea3D — Admin";
    headerSubtitle.textContent = isAdmin ? "Workshop Control" : "3D Print Studio";
    if (customerViewHeaderBtn) customerViewHeaderBtn.classList.toggle("hidden", !isAdmin);
    modeToggleBtn.classList.toggle("hidden", isLock);
    modeToggleBtn.textContent = isAdmin ? "Lock" : "Admin";

    adminBottomNav.classList.toggle("hidden", !isAdmin);
    mainContent.classList.toggle("with-nav", isAdmin);
    mainContent.classList.toggle("with-floating-cart", showFloatingCart);

    // Update nav badges & active state
    if (isAdmin) {
      adminBottomNav.querySelectorAll(".nav-item").forEach((b) => {
        b.classList.toggle("active", b.dataset.tab === state.activeTab);
      });
      badgeOrders.textContent = state.orders.length > 99 ? "99+" : state.orders.length;
      badgeOrders.classList.toggle("hidden", state.orders.length === 0);
      badgePast.textContent = state.pastSales.length > 99 ? "99+" : state.pastSales.length;
      badgePast.classList.toggle("hidden", state.pastSales.length === 0);
      const cu = cartTotalUnits();
      badgeCart.textContent = cu > 99 ? "99+" : cu;
      badgeCart.classList.toggle("hidden", cu === 0);
    }

    // Floating Review Order bar
    floatingCartBar.classList.toggle("hidden", !showFloatingCart);
    floatingCartBar.classList.toggle("with-nav", isAdmin);
    if (showFloatingCart) {
      const u = cartTotalUnits();
      floatingCartBar.innerHTML = `
        <div>
          <div class="bold" style="font-size:14px;">${u} ${u === 1 ? "item" : "items"} in order</div>
          <div class="small notranslate" translate="no" style="opacity:0.86;">${money(cartTotalAmount())}</div>
        </div>
        <button type="button" class="btn btn-orange btn-sm" id="reviewOrderFloatBtn">Review Order →</button>
      `;
      document.getElementById("reviewOrderFloatBtn").onclick = () => {
        state.isGalleryMode = false;
        state.customerViewTab = "REVIEW";
        render();
      };
    }

    if (state.appMode === "CUSTOMER_ORDER") renderOrderEntry();
    else if (isLock) renderAdminLock();
    else if (state.activeTab === "ORDERS") renderActiveOrders();
    else if (state.activeTab === "PAST_SALES") renderPastSales();
    else if (state.activeTab === "DATABASE") renderDatabase();
    else if (state.activeTab === "NEW_ORDER") renderOrderEntry();
    else if (state.activeTab === "STATS") renderStats();
  }

  // ---------- Global Wiring ----------

  syncBtn.onclick = () => syncCurrentMode(true);
  if (customerViewHeaderBtn) {
    customerViewHeaderBtn.onclick = () => {
      state.appMode = "CUSTOMER_ORDER";
      state.isGalleryMode = true;
      state.customerViewTab = "GALLERY";
      if (savedCustomerName && !state.orderNote.trim()) {
        state.orderNote = savedCustomerName;
      }
      window.scrollTo({ top: 0, behavior: "instant" });
      render();
    };
  }
  modeToggleBtn.onclick = () => {
    if (state.appMode === "ADMIN_DASHBOARD") lockAdmin(true);
    else if (sessionPassword) { state.appMode = "ADMIN_DASHBOARD"; render(); }
    else { state.appMode = "ADMIN_LOCK"; state.loginError = ""; render(); }
  };

  adminBottomNav.querySelectorAll(".nav-item").forEach((btn) => {
    btn.onclick = () => {
      state.activeTab = btn.dataset.tab;
      if (btn.dataset.tab === "NEW_ORDER") state.isGalleryMode = false;
      window.scrollTo({ top: 0, behavior: "instant" });
      render();
    };
  });

  // Auto-sync on resume + Auto-Lock Admin on Exit
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      if (!suppressNextAutoLock && state.autoLockOnExit && state.appMode === "ADMIN_DASHBOARD") {
        lockAdmin(false);
      }
    } else {
      suppressNextAutoLock = false;
      const minIntervalMs = state.appMode === "ADMIN_DASHBOARD" ? 10000 : 30000;
      if (
        state.appMode !== "ADMIN_LOCK" &&
        !state.isSyncing &&
        activeMutations === 0 &&
        Date.now() - lastSyncMs > minIntervalMs
      ) {
        syncCurrentMode(false);
      }
    }
  });

  // Register Service Worker for fast iOS/Web PWA startup (always check for latest sw.js)
  if ("serviceWorker" in navigator) {
    const hadSwController = Boolean(navigator.serviceWorker.controller);
    let reloadingForSwUpdate = false;

    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (!hadSwController || reloadingForSwUpdate) return;
      const ae = document.activeElement;
      const isTyping = ae && (ae.tagName === "INPUT" || ae.tagName === "TEXTAREA");
      const modalOpen = !modalBackdrop.classList.contains("hidden");
      if (isTyping || modalOpen || activeMutations > 0) {
        showToast("Update ready — reopen or refresh to apply");
        return;
      }
      reloadingForSwUpdate = true;
      window.location.reload();
    });

    window.addEventListener("load", () => {
      navigator.serviceWorker
        .register("./sw.js", { updateViaCache: "none" })
        .then((reg) => reg.update().catch(() => {}))
        .catch(() => {});
    });
  }

  // Boot with cached catalog, category order, and tracker instantly, then refresh live
  state.categoryOrder = loadCategoryOrderCache();
  state.items = sortItemsByCategoryOrder(loadCatalogCache(), state.categoryOrder);
  const cachedPublicOrders = loadPublicOrdersCache();
  if (cachedPublicOrders.length > 0) {
    state.publicOrders = cachedPublicOrders;
    state.publicTrackerStatus = "READY";
  }
  syncCurrentMode(false);
  render();
})();
