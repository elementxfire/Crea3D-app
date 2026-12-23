(() => {
  "use strict";

  const API_URL =
    "https://script.google.com/macros/s/AKfycbwZPw8mBRlTYUOD8ipa_pZzssYPitmNPBvyRWyEsbbxloI2yeU6RKL5k1BZPNQaLDyA/exec";

  const STORAGE_KEYS = {
    catalog: "crea3d_catalog_cache_v1",
    admin: "crea3d_admin_cache_v1",
    pwdHash: "crea3d_pwd_hash_v1",
    autoLock: "crea3d_auto_lock_v1",
    approvedOrders: "crea3d_approved_orders_v1"
  };

  const NEW_ORDER_TAG = "[NEW]";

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
    orders: [],
    pastSales: [],

    // Order entry
    isGalleryMode: true,
    selectedCategory: "All",
    itemSearch: "",
    isDropdownOpen: false,
    selectedItem: null,
    priceTier: "SALE",
    unitPriceInput: "0.00",
    quantity: 1,
    cart: [],
    filamentColor: null,
    orderNote: "",
    orderNoteError: "",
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
  let lastServerSnapshot = null;
  let lastStatusTapMs = 0;
  let suppressNextAutoLock = false;
  let uploadTargetItem = null;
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

  function safeUrl(url) {
    const raw = String(url ?? "").trim();
    if (!raw) return "";
    const driveMatch =
      raw.match(/\/d\/([a-zA-Z0-9_-]{10,})/) ||
      raw.match(/[?&]id=([a-zA-Z0-9_-]{10,})/);
    if (driveMatch && raw.includes("google.com")) {
      return `https://drive.google.com/thumbnail?id=${driveMatch[1]}&sz=w600`;
    }
    if (/^https?:\/\//i.test(raw) || raw.startsWith("data:image/")) {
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

  function looksLikeTestOrder(order) {
    const n = String(order?.note || "").toLowerCase();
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
    return String(order?.note || "").replace(/\[NEW\]\s*/gi, "").trim();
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

  function normalizeSnapshot(obj) {
    return {
      items: Array.isArray(obj?.items) ? obj.items.map(normalizeItem) : [],
      orders: Array.isArray(obj?.orders)
        ? obj.orders.map((o, i) => normalizeOrder(o, i, "Queued"))
        : [],
      pastSales: Array.isArray(obj?.pastSales)
        ? obj.pastSales.map((o, i) => normalizeOrder(o, i, "Paid"))
        : []
    };
  }

  function saveAdminCache(snap) {
    try {
      localStorage.setItem(STORAGE_KEYS.admin, JSON.stringify(snap));
      localStorage.setItem(STORAGE_KEYS.catalog, JSON.stringify(snap.items));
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
      localStorage.setItem(STORAGE_KEYS.catalog, JSON.stringify(items));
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

  function findCatalogItem(order) {
    const normOrder = normalizeItemKey(order?.name);
    if (!normOrder) return null;
    const normCat = String(order?.category || "").trim().toLowerCase();
    const qty = Number(order?.qty || 1);
    const price = Number(order?.price || 0);
    const unitPrice = qty > 0 ? price / qty : price;

    const pickBest = (candidates) => {
      if (!candidates.length) return null;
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

    // 1. Exact name match
    const exact = state.items.filter((it) => normalizeItemKey(it.name) === normOrder);
    const exactPick = pickBest(exact);
    if (exactPick) return exactPick;

    // 2. Singular/plural stemmed match (e.g. "Eggs" -> "Egg")
    const stemmedOrder = stemItemKey(normOrder);
    const stemmed = state.items.filter((it) => stemItemKey(it.name) === stemmedOrder);
    const stemPick = pickBest(stemmed);
    if (stemPick) return stemPick;

    // 3. Word-level match for renamed/expanded catalog entries (e.g. "Pooh" -> "pooh standing")
    if (normOrder.length >= 3) {
      const orderWords = stemmedOrder.split(" ").filter((w) => w.length >= 2);
      if (orderWords.length > 0) {
        const containing = state.items.filter((it) => {
          const itemWords = new Set(stemItemKey(it.name).split(" ").filter((w) => w.length >= 2));
          return orderWords.every((w) => itemWords.has(w));
        });
        const containPick = pickBest(containing);
        if (containPick) return containPick;
      }
    }
    return null;
  }

  function resolveOrderPhotoUrl(order) {
    if (safeUrl(order?.photoUrl)) return order.photoUrl;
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

  function closeModal() {
    modalBackdrop.classList.add("hidden");
    modalBackdrop.classList.remove("lightbox-mode");
    modalCard.classList.remove("lightbox-card");
    modalCard.innerHTML = "";
  }

  function openModal(html, onBind) {
    modalBackdrop.classList.remove("lightbox-mode");
    modalCard.classList.remove("lightbox-card");
    modalCard.innerHTML = html;
    modalBackdrop.classList.remove("hidden");
    if (onBind) onBind(modalCard);
  }

  function openPhotoPreview(item) {
    const imgSrc = safeUrl(item.photoUrl);
    const inCart = state.cart
      .filter((c) => c.itemName === item.name)
      .reduce((sum, c) => sum + c.qty, 0);
    const details = [item.category];
    if (item.size) details.push(item.size);
    if (item.time) details.push(item.time);
    if (item.grams) {
      const g = String(item.grams).trim();
      details.push(/g$/i.test(g) ? g : `${g}g`);
    }

    modalBackdrop.classList.add("lightbox-mode");
    modalCard.classList.add("lightbox-card");
    modalCard.innerHTML = `
      <div class="lightbox-media" id="lbMedia">
        ${
          imgSrc
            ? `<img src="${esc(imgSrc)}" alt="${esc(item.name)}" class="lightbox-img" id="lbImg" />`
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
            <div class="muted small">${esc(details.join(" • "))}</div>
          </div>
          <span class="lightbox-price notranslate" translate="no">${money(item.price)}</span>
        </div>
        <div class="lightbox-actions">
          <button type="button" class="btn btn-text" id="lbFormBtn">Order Form</button>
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
        chooseItem(item);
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
    }
  }

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !modalBackdrop.classList.contains("hidden")) {
      closeModal();
    }
  });

  modalBackdrop.addEventListener("click", (e) => {
    if (e.target === modalBackdrop) closeModal();
  });

  // ---------- Sync & Auth ----------

  async function syncCurrentMode(showFeedback = true) {
    if (isFetching) return;
    isFetching = true;
    updateSyncFlags();
    try {
      if (state.appMode === "ADMIN_DASHBOARD" && sessionPassword) {
        const res = await rpcCall("getAdminData", { password: sessionPassword });
        const snap = normalizeSnapshot(res);
        if (activeMutations === 0) {
          lastServerSnapshot = snap;
          saveAdminCache(snap);
          state.items = snap.items;
          state.orders = snap.orders;
          state.pastSales = snap.pastSales;
        }
        lastSyncMs = Date.now();
        state.lastSyncedLabel = currentTimeLabel();
        if (showFeedback) showToast("Synced with Google Sheet");
      } else {
        const res = await rpcCall("getPublicCatalog");
        const items = Array.isArray(res?.items) ? res.items.map(normalizeItem) : [];
        state.items = items;
        saveCatalogCache(items);
        lastSyncMs = Date.now();
        if (showFeedback) showToast(`Catalog updated (${items.length} items)`);
      }
    } catch (e) {
      if (showFeedback || state.items.length === 0) {
        showToast(e.message || "Sync failed");
      }
    } finally {
      isFetching = false;
      updateSyncFlags();
      render();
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
            lastServerSnapshot = fresh;
            saveAdminCache(fresh);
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
        sessionPassword = attempt;
        localStorage.setItem(STORAGE_KEYS.pwdHash, attemptHash);
        lastServerSnapshot = snap;
        saveAdminCache(snap);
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

  function quickAddToCart(item) {
    const existing = state.cart.find(
      (c) => c.itemName === item.name && Math.abs(c.unitPrice - item.price) < 0.001
    );
    if (existing) {
      existing.qty += 1;
    } else {
      state.cart.push({
        itemName: item.name,
        category: item.category,
        photoUrl: item.photoUrl,
        unitPrice: item.price,
        cost: item.cost,
        qty: 1
      });
    }
    state.submitBanner = "";
    showToast(`Added "${item.name}" to order`);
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
    const existing = state.cart.find(
      (c) => c.itemName === item.name && Math.abs(c.unitPrice - price) < 0.001
    );
    if (existing) {
      existing.qty += qty;
    } else {
      state.cart.push({
        itemName: item.name,
        category: item.category,
        photoUrl: item.photoUrl,
        unitPrice: price,
        cost: item.cost,
        qty
      });
    }
    state.selectedItem = null;
    state.itemSearch = "";
    state.isDropdownOpen = false;
    state.priceTier = "SALE";
    state.unitPriceInput = "0.00";
    state.quantity = 1;
    state.submitBanner = "";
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
      lines.push(`• ${it.qty}× ${it.itemName} (${money(it.unitPrice)} ea) — ${money(it.unitPrice * it.qty)}`);
    });
    if (summary.note) lines.push("", `Note: ${summary.note}`);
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
    if (state.cart.length > 0 && state.selectedItem) {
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
    const toSend = state.cart.map((c) => ({ ...c }));
    if (includeSelected && state.selectedItem) {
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
        (c) => c.itemName === obj.itemName && Math.abs(c.unitPrice - obj.unitPrice) < 0.001
      );
      if (ex) ex.qty += obj.qty;
      else toSend.push(obj);
    }
    if (toSend.length === 0) {
      showToast("Please select an item first.");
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
    const chosenColor = state.filamentColor || "";
    const baseNote = !chosenColor
      ? rawNote
      : rawNote.toLowerCase().includes(chosenColor.toLowerCase())
      ? rawNote
      : `${rawNote} • Color: ${chosenColor}`;

    const wasAdmin = state.appMode === "ADMIN_DASHBOARD";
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
    state.orderNote = "";
    state.orderNoteError = "";
    state.filamentColor = null;
    state.selectedItem = null;
    state.itemSearch = "";
    state.unitPriceInput = "0.00";
    state.quantity = 1;
    state.priceTier = "SALE";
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
          state.filamentColor = chosenColor || null;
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

  function updateOrderPrice(order, newPrice) {
    if (!sessionPassword || order.rowNumber < 0) return;
    const pwd = sessionPassword;
    const estCost = Math.max(0, order.price - order.profit);
    const oldPrice = order.price;
    const oldProfit = order.profit;

    state.orders = state.orders.map((o) =>
      o.rowNumber === order.rowNumber
        ? { ...o, price: newPrice, profit: newPrice - estCost }
        : o
    );
    activeMutations++;
    updateSyncFlags();
    saveAdminCache({ items: state.items, orders: state.orders, pastSales: state.pastSales });
    showToast(`Price updated → ${money(newPrice)}`);
    render();

    queueMutation(async () => {
      try {
        const row = resolveRowNumber(order, lastServerSnapshot?.orders);
        await rpcCall("updateOrderPrice", {
          password: pwd,
          rowNumber: row,
          expectedName: order.name,
          newTotalPrice: newPrice
        });
        activeMutations = Math.max(0, activeMutations - 1);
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
    updateSyncFlags();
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
      updateSyncFlags();
      render();
    }
  });

  // ---------- Rendering Helpers ----------

  function thumbHtml(photoUrl, category, alt, small = false) {
    const src = safeUrl(photoUrl);
    const cls = small ? "thumb sm" : "thumb";
    if (src) {
      return `<div class="${cls}"><img src="${esc(src)}" alt="${esc(alt)}" loading="lazy" /></div>`;
    }
    return `<div class="${cls}">${categoryEmoji(category)}</div>`;
  }

  function renderOrderEntry() {
    const isAdmin = state.appMode === "ADMIN_DASHBOARD";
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

    let html = `
      <div class="mode-switcher">
        <button type="button" class="mode-tab ${state.isGalleryMode ? "active" : ""}" id="tabGallery">Visual Gallery</button>
        <button type="button" class="mode-tab ${!state.isGalleryMode ? "active" : ""}" id="tabForm">Order Form${units > 0 ? ` (${units})` : ""}</button>
      </div>
    `;

    if (state.isGalleryMode) {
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
              ? `<div class="card empty-state">${state.items.length === 0 ? "Loading catalog from Google Sheet…" : "No matching items found."}</div>`
              : `<div class="gallery-grid">
                  ${filtered
                    .map((it, idx) => {
                      const imgSrc = safeUrl(it.photoUrl);
                      const inCart = qtyByName.get(it.name) || 0;
                      return `
                        <div class="gallery-card">
                          <div class="gallery-img-box" data-pick-idx="${idx}">
                            ${imgSrc ? `<img src="${esc(imgSrc)}" alt="${esc(it.name)}" loading="lazy" />` : `<span class="gallery-placeholder">${categoryEmoji(it.category)}</span>`}
                            <span class="price-badge notranslate" translate="no">${money(it.price)}</span>
                            ${imgSrc ? `<span class="not-actual-size-badge">${esc(getNotActualSizeText())}</span>` : ""}
                            ${inCart > 0 ? `<span class="cart-badge-pill">${inCart} in cart</span>` : ""}
                          </div>
                          <div class="gallery-body">
                            <div class="gallery-title">${esc(it.name)}</div>
                            <div class="gallery-cat">${esc(it.category)}</div>
                            <div class="gallery-actions">
                              <button type="button" class="btn btn-orange-soft btn-sm flex-1" data-quick-idx="${idx}">+ Add</button>
                            </div>
                          </div>
                        </div>`;
                    })
                    .join("")}
                </div>`
          }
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
                        <div class="muted small">${money(c.unitPrice)} each</div>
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
            <label class="field-label" for="orderNoteInput">Customer Name *</label>
            <input id="orderNoteInput" class="input${state.orderNoteError ? " error" : ""}" type="text" placeholder="Enter your name (required), plus any note" value="${esc(state.orderNote)}" />
            ${
              state.orderNoteError
                ? `<div class="field-error">${esc(state.orderNoteError)}</div>`
                : `<div class="muted small" style="margin-top:4px;">Required so we know who placed this order</div>`
            }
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
    document.getElementById("tabGallery").onclick = () => { state.isGalleryMode = true; render(); };
    document.getElementById("tabForm").onclick = () => { state.isGalleryMode = false; render(); };

    mainContent.querySelectorAll("[data-cat]").forEach((btn) => {
      btn.onclick = () => {
        state.selectedCategory = btn.dataset.cat;
        if (!state.isGalleryMode) state.isDropdownOpen = true;
        render();
      };
    });

    if (state.isGalleryMode) {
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

      document.getElementById("qtyMinus").onclick = () => { state.quantity = Math.max(1, state.quantity - 1); render(); };
      document.getElementById("qtyPlus").onclick = () => { state.quantity = Math.min(999, state.quantity + 1); render(); };
      document.getElementById("addToCartBtn").onclick = addSelectedToCart;

      const clrCart = document.getElementById("clearCartBtn");
      if (clrCart) clrCart.onclick = () => { state.cart = []; render(); };

      mainContent.querySelectorAll("[data-cart-dec]").forEach((b) => {
        b.onclick = () => {
          const i = Number(b.dataset.cartDec);
          state.cart[i].qty -= 1;
          if (state.cart[i].qty <= 0) state.cart.splice(i, 1);
          render();
        };
      });
      mainContent.querySelectorAll("[data-cart-inc]").forEach((b) => {
        b.onclick = () => {
          const i = Number(b.dataset.cartInc);
          state.cart[i].qty += 1;
          render();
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
      noteInput.oninput = (e) => {
        state.orderNote = e.target.value;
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

      const shareBtn = document.getElementById("shareSummaryBtn");
      if (shareBtn && state.lastSummary) {
        shareBtn.onclick = () => shareOrderSummary(state.lastSummary);
      }

      document.getElementById("submitOrderBtn").onclick = requestSubmitOrder;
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
          html += `
            <div class="${cardCls}">
              <div class="row">
                ${
                  state.isSelectionMode
                    ? `<input type="checkbox" class="order-check" data-select-row="${o.rowNumber}" ${isChecked ? "checked" : ""} ${isPendingSave ? "disabled" : ""} />`
                    : ""
                }
                ${thumbHtml(resolveOrderPhotoUrl(o), o.category, o.name)}
                <div class="flex-1">
                  <div class="row" style="gap:6px;flex-wrap:wrap;">
                    <span class="bold" style="font-size:15px;">${esc(o.name)}</span>
                    <span class="muted bold small">×${o.qty}</span>
                    <span class="pill pill-new">NEW</span>
                    ${isPendingSave ? `<span class="pill pill-saving">Saving…</span>` : ""}
                  </div>
                  ${meta ? `<div class="muted small">${esc(meta)}</div>` : ""}
                  ${specs.length ? `<div class="small bold teal" style="margin-top:2px;">${esc(specs.join(" • "))}</div>` : ""}
                </div>
                <button type="button" class="price-pill notranslate" translate="no" data-edit-row="${o.rowNumber}">${money(o.price)}</button>
              </div>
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
          html += `
            <div class="${cardCls}">
              <div class="row">
                ${
                  state.isSelectionMode
                    ? `<input type="checkbox" class="order-check" data-select-row="${o.rowNumber}" ${isChecked ? "checked" : ""} ${isPending ? "disabled" : ""} />`
                    : ""
                }
                ${thumbHtml(resolveOrderPhotoUrl(o), o.category, o.name)}
                <div class="flex-1">
                  <div class="row" style="gap:6px;flex-wrap:wrap;">
                    <span class="bold" style="font-size:15px;">${esc(o.name)}</span>
                    <span class="muted bold small">×${o.qty}</span>
                    ${isTestFlag ? `<span class="pill pill-test">TEST?</span>` : isNoNameFlag ? `<span class="pill pill-test">NO NAME?</span>` : ""}
                    ${isPending ? `<span class="pill pill-saving">Saving…</span>` : ""}
                  </div>
                  ${meta ? `<div class="muted small">${esc(meta)}</div>` : ""}
                  ${specs.length ? `<div class="small bold teal" style="margin-top:2px;">${esc(specs.join(" • "))}</div>` : ""}
                </div>
                <button type="button" class="price-pill notranslate" translate="no" data-edit-row="${o.rowNumber}">${money(o.price)}</button>
                <button type="button" class="delete-icon-btn" data-del-row="${o.rowNumber}" aria-label="Delete order">🗑</button>
              </div>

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
        s.note.toLowerCase().includes(q) ||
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

  function renderDatabase() {
    const cats = getCategories();
    const q = state.dbSearch.trim().toLowerCase();
    const visible = state.items.filter((it) => {
      const catOk = state.dbCategory === "All" || it.category === state.dbCategory;
      const qOk = !q || it.name.toLowerCase().includes(q) || it.category.toLowerCase().includes(q);
      return catOk && qOk;
    });

    mainContent.innerHTML = `
      <div class="stack-md">
        <div class="row-between">
          <div>
            <h2 style="font-size:20px;color:var(--teal);">Master Item Database</h2>
            <div class="muted small">${state.items.length} items synced from Google Sheet</div>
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
                <div class="card row">
                  ${thumbHtml(it.photoUrl, it.category, it.name)}
                  <div class="flex-1">
                    <div class="bold">${esc(it.name)}</div>
                    <div class="muted small">${esc(it.category)} • ${money(it.price)}${it.grams ? ` • ${esc(it.grams)}` : ""}</div>
                  </div>
                  <button type="button" class="btn btn-outline btn-sm" data-upload-idx="${idx}">Set Photo</button>
                </div>`
                )
                .join("")
        }
      </div>
    `;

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
    mainContent.querySelectorAll("[data-upload-idx]").forEach((btn) => {
      btn.onclick = () => {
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
    if (tc) tc.onclick = () => { state.appMode = "CUSTOMER_ORDER"; state.isGalleryMode = true; render(); };
    const la = document.getElementById("lockAdminBtn");
    if (la) la.onclick = () => lockAdmin(true);
  }

  function render() {
    const isAdmin = state.appMode === "ADMIN_DASHBOARD";
    const isLock = state.appMode === "ADMIN_LOCK";
    const showOrderView = state.appMode === "CUSTOMER_ORDER" || (isAdmin && state.activeTab === "NEW_ORDER");
    const showFloatingCart = showOrderView && state.isGalleryMode && state.cart.length > 0;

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
      if (
        state.appMode !== "ADMIN_LOCK" &&
        !state.isSyncing &&
        activeMutations === 0 &&
        Date.now() - lastSyncMs > 5000
      ) {
        syncCurrentMode(false);
      }
    }
  });

  // Register Service Worker for fast iOS/Web PWA startup (always check for latest sw.js)
  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
      navigator.serviceWorker
        .register("./sw.js", { updateViaCache: "none" })
        .then((reg) => reg.update().catch(() => {}))
        .catch(() => {});
    });
  }

  // Boot with cached catalog instantly, then refresh live
  state.items = loadCatalogCache();
  render();
  syncCurrentMode(false);
})();
