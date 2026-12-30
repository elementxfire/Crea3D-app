const PHOTO_FOLDER_NAME = "Crea3D Item Photos";
const SALES_SHEET_NAME = "Sales Tracker";
const PAST_SALES_SHEET = "Past Sales";
const DB_SHEET_NAME = "Database";
const PHOTO_MAP_SHEET = "Item Photos";
const CATEGORY_ORDER_PROP = "CATEGORY_ORDER_JSON";

// ScriptCache keys & TTLs (seconds)
const CACHE_CATALOG_KEY = "crea3d_public_catalog_v1";
const CACHE_ORDERS_KEY = "crea3d_public_orders_v1";
const CACHE_CATALOG_TTL_SEC = 600; // 10 minutes (auto-cleared on any catalog/photo/order edit)
const CACHE_ORDERS_TTL_SEC = 120;  // 2 minutes (auto-cleared on any order status/submit/delete)
const CACHE_CHUNK_CHARS = 85000;   // Safely under CacheService's 100 KB per-key limit
const CACHE_MAX_CHUNKS = 8;

function doPost(e) {
  try {
    const body = JSON.parse((e && e.postData && e.postData.contents) ? e.postData.contents : "{}");
    const action = body.action;
    let data;

    if (action === "getPublicCatalog") data = getPublicCatalog();
    else if (action === "getPublicOrders") data = getPublicOrders();
    else if (action === "saveCategoryOrder") data = saveCategoryOrder(body.password, body.categoryOrder);
    else if (action === "unlockAdminApp") data = unlockAdminApp(body.password);
    else if (action === "getAdminData") data = getAdminData(body.password);
    else if (action === "changeAdminPassword") data = changeAdminPassword(body.currentPassword, body.newPassword);
    else if (action === "submitOrderBatch") data = submitOrderBatch(body.payload);
    else if (action === "updateOrderStatus") data = updateOrderStatus(body.password, body.rowNumber, body.newStatus);
    else if (action === "reopenPastSale") data = reopenPastSale(body.password, body.rowNumber, body.expectedName);
    else if (action === "deleteOrderRow") data = deleteOrderRow(body.password, body.rowNumber, body.expectedName);
    else if (action === "deletePastSaleRow") data = deletePastSaleRow(body.password, body.rowNumber, body.expectedName);
    else if (action === "uploadItemPhoto") data = uploadItemPhoto(body.password, body.rowNumber, body.itemName, body.itemCategory, body.base64DataUrl);
    else if (action === "addCatalogItem") data = addCatalogItem(body.password, body.item);
    else if (action === "updateCatalogItem") data = updateCatalogItem(body.password, body.rowNumber, body.expectedName, body.item);
    else if (action === "deleteCatalogItem") data = deleteCatalogItem(body.password, body.rowNumber, body.expectedName);
    else throw new Error("Unknown action: " + action);

    return ContentService.createTextOutput(JSON.stringify({ ok: true, result: data }))
      .setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService.createTextOutput(JSON.stringify({ ok: false, error: err.message || String(err) }))
      .setMimeType(ContentService.MimeType.JSON);
  }
}

function doGet(e) {
  const isAdmin = !!(e && e.parameter && String(e.parameter.mode || "").toLowerCase() === "admin");
  const tpl = HtmlService.createTemplateFromFile("Index");
  tpl.appMode = isAdmin ? "admin" : "order";
  return tpl.evaluate()
    .setTitle(isAdmin ? "Crea3D — Admin" : "Crea3D — Order")
    .addMetaTag("viewport", "width=device-width, initial-scale=1, maximum-scale=1");
}

/**
 * Simple trigger: clears cached public payloads whenever you edit the Google Sheet by hand.
 */
function onEdit() {
  invalidateAllCaches_();
}

// ---------- ScriptCache Helpers (Fast Cold Loads) ----------

function cacheGetJson_(baseKey) {
  try {
    const cache = CacheService.getScriptCache();
    const metaRaw = cache.get(baseKey + ":meta");
    if (!metaRaw) return null;
    const count = parseInt(metaRaw, 10) || 0;
    if (count <= 0 || count > CACHE_MAX_CHUNKS) return null;

    const keys = [];
    for (let i = 0; i < count; i++) keys.push(baseKey + ":" + i);
    const chunks = cache.getAll(keys);
    let combined = "";
    for (let i = 0; i < count; i++) {
      const part = chunks[baseKey + ":" + i];
      if (typeof part !== "string") return null;
      combined += part;
    }
    return JSON.parse(combined);
  } catch (e) {
    return null;
  }
}

function cachePutJson_(baseKey, obj, ttlSeconds) {
  try {
    const json = JSON.stringify(obj);
    const count = Math.ceil(json.length / CACHE_CHUNK_CHARS);
    if (count <= 0 || count > CACHE_MAX_CHUNKS) return;

    const entries = {};
    entries[baseKey + ":meta"] = String(count);
    for (let i = 0; i < count; i++) {
      entries[baseKey + ":" + i] = json.slice(i * CACHE_CHUNK_CHARS, (i + 1) * CACHE_CHUNK_CHARS);
    }
    CacheService.getScriptCache().putAll(entries, ttlSeconds);
  } catch (e) {
    // Ignore cache quota/serialization errors; live reads still work
  }
}

function cacheRemove_(baseKey) {
  try {
    const keys = [baseKey + ":meta"];
    for (let i = 0; i < CACHE_MAX_CHUNKS; i++) keys.push(baseKey + ":" + i);
    CacheService.getScriptCache().removeAll(keys);
  } catch (e) {}
}

function invalidateCatalogCache_() {
  cacheRemove_(CACHE_CATALOG_KEY);
}

function invalidateOrdersCache_() {
  cacheRemove_(CACHE_ORDERS_KEY);
}

function invalidateAllCaches_() {
  cacheRemove_(CACHE_CATALOG_KEY);
  cacheRemove_(CACHE_ORDERS_KEY);
}

// ---------- Auth ----------

function getAdminPassword_() {
  return PropertiesService.getScriptProperties().getProperty("adminPassword") || "1234";
}

function isValidAdmin_(password) {
  return String(password || "") === String(getAdminPassword_());
}

function requireAdmin_(password) {
  if (!isValidAdmin_(password)) {
    throw new Error("Unauthorized. Please unlock Admin with your password.");
  }
}

function unlockAdminApp(attempt) {
  if (!isValidAdmin_(attempt)) return { ok: false };
  return { ok: true, data: buildAdminPayload_() };
}

function getAdminData(password) {
  requireAdmin_(password);
  return buildAdminPayload_();
}

function changeAdminPassword(currentPassword, newPassword) {
  requireAdmin_(currentPassword);
  const cleaned = String(newPassword || "").trim();
  if (!cleaned) throw new Error("Please enter a new password.");
  PropertiesService.getScriptProperties().setProperty("adminPassword", cleaned);
  return { ok: true };
}

function resetAdminPassword() {
  PropertiesService.getScriptProperties().setProperty("adminPassword", "1234");
}

// ---------- Category Ordering ----------

function getCategoryOrder_() {
  try {
    const raw = PropertiesService.getScriptProperties().getProperty(CATEGORY_ORDER_PROP);
    const parsed = raw ? JSON.parse(raw) : [];
    return cleanCategoryOrder_(parsed);
  } catch (e) {
    return [];
  }
}

function cleanCategoryOrder_(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = {};
  const out = [];
  raw.forEach(entry => {
    const trimmed = String(entry || "").trim();
    if (!trimmed || trimmed.toLowerCase() === "all") return;
    const key = trimmed.toLowerCase();
    if (!seen[key]) {
      seen[key] = true;
      out.push(trimmed);
    }
  });
  return out;
}

function sortItemsByCategoryOrder_(items, categoryOrder) {
  if (!Array.isArray(items) || items.length <= 1 || !Array.isArray(categoryOrder) || !categoryOrder.length) {
    return items || [];
  }
  const rank = {};
  categoryOrder.forEach((cat, idx) => {
    const key = String(cat || "").trim().toLowerCase();
    if (key && rank[key] === undefined) rank[key] = idx;
  });
  return items
    .map((item, idx) => ({ item: item, idx: idx }))
    .sort((a, b) => {
      const ka = String(a.item.category || "").trim().toLowerCase();
      const kb = String(b.item.category || "").trim().toLowerCase();
      const ra = rank[ka] !== undefined ? rank[ka] : 999999;
      const rb = rank[kb] !== undefined ? rank[kb] : 999999;
      return (ra - rb) || (a.idx - b.idx);
    })
    .map(x => x.item);
}

function saveCategoryOrder(password, categoryOrder) {
  requireAdmin_(password);
  const cleaned = cleanCategoryOrder_(categoryOrder);
  PropertiesService.getScriptProperties().setProperty(CATEGORY_ORDER_PROP, JSON.stringify(cleaned));
  invalidateCatalogCache_();
  return { ok: true, categoryOrder: cleaned };
}

// ---------- Public Read Endpoints (Cached via ScriptCache) ----------

function getPublicCatalog() {
  const cached = cacheGetJson_(CACHE_CATALOG_KEY);
  if (cached && Array.isArray(cached.items)) {
    return cached;
  }

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const dbInfo = findDbSheet_(ss);
  const photoMap = readPhotoMap_(ss);
  const categoryOrder = getCategoryOrder_();
  const allItems = sortItemsByCategoryOrder_(
    readItems_(dbInfo.sheet, dbInfo.headerRow, dbInfo.cols, photoMap),
    categoryOrder
  );
  const payload = {
    categoryOrder: categoryOrder,
    items: allItems.map(it => ({
      rowNumber: it.rowNumber,
      category: it.category,
      name: it.name,
      size: it.size,
      grams: it.grams,
      time: it.time,
      price: it.price,
      photoUrl: it.photoUrl
    }))
  };
  cachePutJson_(CACHE_CATALOG_KEY, payload, CACHE_CATALOG_TTL_SEC);
  return payload;
}

function sanitizePublicOrderNote_(rawNote) {
  const text = String(rawNote || "").trim();
  if (!text) return "";

  const isCustom = /\[CUSTOM\]/i.test(text);
  const imgMatch = text.match(/\[IMG:([^\]]+)\]/i);
  const imgTag = imgMatch ? ("[IMG:" + imgMatch[1].trim() + "]") : "";

  const stripped = text
    .replace(/\[IMG:[^\]]+\]/gi, " ")
    .replace(/\[NEW\]\s*/gi, " ")
    .replace(/\[CUSTOM\]\s*/gi, " ")
    .replace(/\[WO-\d+\]\s*/gi, " ")
    .trim();

  const segments = stripped
    .split(/\s*•\s*/)
    .map(s => s.trim())
    .filter(Boolean);

  let requester = "";
  let colors = "";
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (/^(WA|WhatsApp|Phone|Tel):/i.test(seg)) continue;
    if (/^Colors?:/i.test(seg)) {
      if (!colors) colors = seg;
      continue;
    }
    if (/^Note:/i.test(seg)) continue;
    if (!requester) {
      requester = seg
        .replace(/(?:WA|WhatsApp|Phone|Tel):\s*[+\d\s\-()]{5,}/gi, "")
        .replace(/\+?\d[\d\s\-()]{6,}\d/g, "")
        .replace(/\s{2,}/g, " ")
        .trim()
        .slice(0, 36);
    }
  }

  const parts = [];
  if (isCustom) parts.push("[CUSTOM]");
  if (requester) parts.push(requester);
  if (colors) parts.push(colors);
  let out = parts.join(" • ");
  if (imgTag) out = out ? (out + " " + imgTag) : imgTag;
  return out;
}

function getPublicOrders() {
  const cached = cacheGetJson_(CACHE_ORDERS_KEY);
  if (cached && Array.isArray(cached.orders)) {
    return cached;
  }

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const dbInfo = findDbSheet_(ss);
  const salesInfo = findSalesSheet_(ss);
  const photoMap = readPhotoMap_(ss);

  const items = readItems_(dbInfo.sheet, dbInfo.headerRow, dbInfo.cols, photoMap);
  const itemByName = {};
  items.forEach(it => { itemByName[it.name.toLowerCase().trim()] = it; });

  const orders = readOrders_(salesInfo.sheet, salesInfo.headerRow, salesInfo.cols, itemByName);
  const publicOrders = orders
    .filter(o => String(o.status || "").toLowerCase() !== "paid")
    .map(o => ({
      rowNumber: o.rowNumber,
      date: o.date,
      name: o.name,
      qty: o.qty,
      status: o.status,
      note: sanitizePublicOrderNote_(o.note),
      photoUrl: o.photoUrl,
      category: o.category
    }));

  const payload = { orders: publicOrders };
  cachePutJson_(CACHE_ORDERS_KEY, payload, CACHE_ORDERS_TTL_SEC);
  return payload;
}

function buildAdminPayload_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const dbInfo = findDbSheet_(ss);
  const salesInfo = findSalesSheet_(ss);
  const photoMap = readPhotoMap_(ss);
  const categoryOrder = getCategoryOrder_();

  const items = sortItemsByCategoryOrder_(
    readItems_(dbInfo.sheet, dbInfo.headerRow, dbInfo.cols, photoMap),
    categoryOrder
  );
  const itemByName = {};
  items.forEach(it => { itemByName[it.name.toLowerCase().trim()] = it; });

  const orders = readOrders_(salesInfo.sheet, salesInfo.headerRow, salesInfo.cols, itemByName);
  const pastSales = readPastSales_(ss, itemByName);

  // Warm public caches opportunistically whenever admin data is built
  cachePutJson_(
    CACHE_CATALOG_KEY,
    {
      categoryOrder: categoryOrder,
      items: items.map(it => ({
        rowNumber: it.rowNumber,
        category: it.category,
        name: it.name,
        size: it.size,
        grams: it.grams,
        time: it.time,
        price: it.price,
        photoUrl: it.photoUrl
      }))
    },
    CACHE_CATALOG_TTL_SEC
  );
  cachePutJson_(
    CACHE_ORDERS_KEY,
    {
      orders: orders
        .filter(o => String(o.status || "").toLowerCase() !== "paid")
        .map(o => ({
          rowNumber: o.rowNumber,
          date: o.date,
          name: o.name,
          qty: o.qty,
          status: o.status,
          note: sanitizePublicOrderNote_(o.note),
          photoUrl: o.photoUrl,
          category: o.category
        }))
    },
    CACHE_ORDERS_TTL_SEC
  );

  return {
    categoryOrder: categoryOrder,
    items: items,
    orders: orders,
    pastSales: pastSales,
    dbSheetName: dbInfo.sheet.getName(),
    salesSheetName: salesInfo.sheet.getName()
  };
}

// ---------- In-App Catalog Add / Edit / Delete ----------

function normalizeCatalogInput_(item) {
  const src = item || {};
  const name = String(src.name || "").trim();
  const category = String(src.category || "").trim() || "General";
  if (!name) throw new Error("Item name is required.");
  return {
    name: name,
    category: category,
    size: String(src.size || "").trim(),
    grams: String(src.grams || "").trim(),
    time: String(src.time || "").trim(),
    cost: Math.max(0, parseMoney_(src.cost)),
    amigo: Math.max(0, parseMoney_(src.amigo)),
    regular: Math.max(0, parseMoney_(src.regular)),
    price: Math.max(0, parseMoney_(src.price))
  };
}

function writeCatalogFieldsToRow_(sheet, row, cols, fields) {
  if (cols.category) setCellSafe_(sheet.getRange(row, cols.category), fields.category);
  if (cols.articulo) setCellSafe_(sheet.getRange(row, cols.articulo), fields.name);
  if (cols.size) setCellSafe_(sheet.getRange(row, cols.size), fields.size);
  if (cols.grams) setCellSafe_(sheet.getRange(row, cols.grams), fields.grams);
  if (cols.printTime) setCellSafe_(sheet.getRange(row, cols.printTime), fields.time);
  if (cols.cost) sheet.getRange(row, cols.cost).setValue(fields.cost).setNumberFormat("$#,##0.00");
  if (cols.amigo) sheet.getRange(row, cols.amigo).setValue(fields.amigo).setNumberFormat("$#,##0.00");
  if (cols.regular) sheet.getRange(row, cols.regular).setValue(fields.regular).setNumberFormat("$#,##0.00");
  if (cols.price) sheet.getRange(row, cols.price).setValue(fields.price).setNumberFormat("$#,##0.00");
}

function findNextEmptyDbRow_(sheet, headerRow, cols) {
  const lastRow = Math.max(headerRow, sheet.getLastRow());
  const nameCol = cols.articulo || 2;
  const vals = sheet.getRange(1, nameCol, lastRow, 1).getDisplayValues();
  let lastFilled = headerRow;
  for (let r = lastRow - 1; r >= headerRow; r--) {
    if (String(vals[r][0]).trim() !== "") {
      lastFilled = r + 1;
      break;
    }
  }
  return lastFilled + 1;
}

function renamePhotoMapping_(ss, oldName, oldCategory, newName, newCategory) {
  const sheet = ss.getSheetByName(PHOTO_MAP_SHEET);
  if (!sheet || sheet.getLastRow() < 2) return;
  const prevName = String(oldName || "").trim().toLowerCase();
  const prevCat = String(oldCategory || "").trim().toLowerCase();
  if (!prevName) return;
  const vals = sheet.getRange(2, 1, sheet.getLastRow() - 1, 2).getDisplayValues();
  for (let i = 0; i < vals.length; i++) {
    const rCat = String(vals[i][0] || "").trim().toLowerCase();
    const rName = String(vals[i][1] || "").trim().toLowerCase();
    if (rName === prevName && (!prevCat || rCat === prevCat)) {
      sheet.getRange(i + 2, 1, 1, 2).setValues([[newCategory, newName]]);
      return;
    }
  }
}

function addCatalogItem(password, item) {
  requireAdmin_(password);
  const fields = normalizeCatalogInput_(item);
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const dbInfo = findDbSheet_(ss);
  const sheet = dbInfo.sheet;
  const cols = dbInfo.cols;
  if (!cols.articulo) throw new Error("Could not find 'Artículo' column on " + sheet.getName());

  const targetRow = findNextEmptyDbRow_(sheet, dbInfo.headerRow, cols);
  writeCatalogFieldsToRow_(sheet, targetRow, cols, fields);
  SpreadsheetApp.flush();
  invalidateAllCaches_();

  const res = buildAdminPayload_();
  res.ok = true;
  res.addedRowNumber = targetRow;
  return res;
}

function updateCatalogItem(password, rowNumber, expectedName, item) {
  requireAdmin_(password);
  const fields = normalizeCatalogInput_(item);
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const dbInfo = findDbSheet_(ss);
  const sheet = dbInfo.sheet;
  const cols = dbInfo.cols;
  const row = Number(rowNumber);

  if (!cols.articulo) throw new Error("Could not find 'Artículo' column on " + sheet.getName());
  if (row <= dbInfo.headerRow || row > sheet.getLastRow()) {
    throw new Error("Catalog item row not found. Tap Sync and try again.");
  }

  const currentName = String(sheet.getRange(row, cols.articulo).getDisplayValue()).trim();
  const currentCat = cols.category ? String(sheet.getRange(row, cols.category).getDisplayValue()).trim() : "";
  if (expectedName && currentName && currentName.toLowerCase() !== String(expectedName).trim().toLowerCase()) {
    throw new Error("Catalog row changed since last sync. Tap Sync and try again.");
  }

  writeCatalogFieldsToRow_(sheet, row, cols, fields);
  if (
    currentName &&
    (currentName.toLowerCase() !== fields.name.toLowerCase() ||
      currentCat.toLowerCase() !== fields.category.toLowerCase())
  ) {
    renamePhotoMapping_(ss, currentName, currentCat, fields.name, fields.category);
  }

  SpreadsheetApp.flush();
  invalidateAllCaches_();

  const res = buildAdminPayload_();
  res.ok = true;
  res.updatedRowNumber = row;
  return res;
}

function deleteCatalogItem(password, rowNumber, expectedName) {
  requireAdmin_(password);
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const dbInfo = findDbSheet_(ss);
  const sheet = dbInfo.sheet;
  const cols = dbInfo.cols;
  const row = Number(rowNumber);

  if (!cols.articulo) throw new Error("Could not find 'Artículo' column on " + sheet.getName());
  if (row <= dbInfo.headerRow || row > sheet.getLastRow()) {
    throw new Error("Catalog item row not found. Tap Sync and try again.");
  }

  const actualName = String(sheet.getRange(row, cols.articulo).getDisplayValue()).trim();
  if (expectedName && actualName && actualName.toLowerCase() !== String(expectedName).trim().toLowerCase()) {
    throw new Error("Catalog row changed since last sync. Tap Sync and try again.");
  }

  sheet.deleteRow(row);
  SpreadsheetApp.flush();
  invalidateAllCaches_();

  const res = buildAdminPayload_();
  res.ok = true;
  return res;
}

// ---------- Order Mutations ----------

function submitOrderBatch(batchPayload) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const salesInfo = findSalesSheet_(ss);
  const dbInfo = findDbSheet_(ss);
  const photoMap = readPhotoMap_(ss);
  const dbItems = readItems_(dbInfo.sheet, dbInfo.headerRow, dbInfo.cols, photoMap);

  const dbByKey = {};
  const dbByName = {};
  dbItems.forEach(it => {
    dbByKey[(it.category + "||" + it.name).toLowerCase()] = it;
    dbByName[it.name.toLowerCase()] = it;
  });

  const isAdminCall = !!(batchPayload && batchPayload.adminPassword && isValidAdmin_(batchPayload.adminPassword));
  const sheet = salesInfo.sheet;
  let cols = salesInfo.cols;

  if (!cols.name) throw new Error("Could not find 'Name' column on " + sheet.getName());
  if (cols.status === undefined) {
    cols.status = sheet.getLastColumn() + 1;
    sheet.getRange(salesInfo.headerRow, cols.status).setValue("Status");
  }
  if (cols.note === undefined) {
    cols.note = sheet.getLastColumn() + 1;
    sheet.getRange(salesInfo.headerRow, cols.note).setValue("Note");
  }

  const orderItems = (batchPayload && batchPayload.items) ? batchPayload.items : [];
  if (!orderItems.length) throw new Error("No items in work order.");

  let orderTag = "";
  if (orderItems.length > 1) {
    const props = PropertiesService.getScriptProperties();
    const nextNum = (parseInt(props.getProperty("workOrderSeq") || "0", 10) || 0) + 1;
    props.setProperty("workOrderSeq", String(nextNum));
    orderTag = "WO-" + ("000" + nextNum).slice(-3);
  }

  const baseNote = String(batchPayload.note || "").trim();
  const combinedNote = orderTag ? (baseNote ? "[" + orderTag + "] " + baseNote : "[" + orderTag + "]") : baseNote;
  const today = Utilities.formatDate(new Date(), ss.getSpreadsheetTimeZone(), "yyyy-MM-dd");
  const nameCol = cols.name || 3;
  let nextRow = findNextEmptyOrderRow_(sheet, salesInfo.headerRow, cols);

  orderItems.forEach(it => {
    const checkMerges = sheet.getRange(nextRow, nameCol).getMergedRanges();
    let blockEnd = nextRow;
    if (checkMerges && checkMerges.length > 0) {
      if (checkMerges[0].getRow() < nextRow) {
        nextRow = checkMerges[0].getLastRow() + 1;
        const nextCheck = sheet.getRange(nextRow, nameCol).getMergedRanges();
        blockEnd = (nextCheck && nextCheck.length > 0) ? nextCheck[0].getLastRow() : nextRow;
      } else {
        blockEnd = checkMerges[0].getLastRow();
      }
    }

    const key = ((it.category || "") + "||" + (it.itemName || "")).toLowerCase();
    const dbMatch = dbByKey[key] || dbByName[String(it.itemName || "").toLowerCase()];

    const qty = Math.max(1, Number(it.qty) || 1);
    const unitPrice = isAdminCall
      ? (Number(it.unitPrice) || 0)
      : (dbMatch ? Number(dbMatch.price || 0) : (Number(it.unitPrice) || 0));
    const cost = dbMatch ? Number(dbMatch.cost || 0) : (Number(it.cost) || 0);
    const photoUrl = (dbMatch && dbMatch.photoUrl) ? dbMatch.photoUrl : (it.photoUrl || "");

    const totalPrice = unitPrice * qty;
    const totalProfit = (unitPrice - cost) * qty;

    if (cols.date) {
      const dateCell = sheet.getRange(nextRow, cols.date);
      if (!dateCell.getFormula()) dateCell.setValue(today);
    }
    if (cols.picture && photoUrl && !String(photoUrl).toLowerCase().startsWith("data:")) {
      try {
        const picCell = sheet.getRange(nextRow, cols.picture);
        if (!picCell.getFormula()) picCell.setFormula('=IMAGE("' + String(photoUrl).replace(/=w\d+$/, "") + '")');
      } catch (e) {}
    }

    setCellSafe_(sheet.getRange(nextRow, cols.name), it.itemName);
    if (cols.qty) setCellSafe_(sheet.getRange(nextRow, cols.qty), qty);
    if (cols.price) sheet.getRange(nextRow, cols.price).setValue(totalPrice).setNumberFormat("$#,##0.00");
    if (cols.profit) sheet.getRange(nextRow, cols.profit).setValue(totalProfit).setNumberFormat("$#,##0.00");
    syncStatusCells_(sheet, nextRow, cols, "Queued");
    if (cols.note && combinedNote) sheet.getRange(nextRow, cols.note).setValue(combinedNote);

    nextRow = blockEnd + 1;
  });

  SpreadsheetApp.flush();
  invalidateOrdersCache_();
  if (isAdminCall) {
    const res = buildAdminPayload_();
    res.ok = true;
    res.workOrderTag = orderTag;
    res.addedCount = orderItems.length;
    return res;
  }
  return { ok: true, workOrderTag: orderTag, addedCount: orderItems.length };
}

function updateOrderStatus(password, rowNumber, newStatus) {
  requireAdmin_(password);
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const salesInfo = findSalesSheet_(ss);
  const sheet = salesInfo.sheet;
  let cols = salesInfo.cols;
  const row = Number(rowNumber);

  if (newStatus === "Paid") {
    archiveOrderRowToPastSales_(ss, sheet, salesInfo.headerRow, cols, row);
    SpreadsheetApp.flush();
    invalidateOrdersCache_();
    const res = buildAdminPayload_();
    res.movedToPast = true;
    return res;
  }
  if (cols.status === undefined) {
    cols.status = sheet.getLastColumn() + 1;
    sheet.getRange(salesInfo.headerRow, cols.status).setValue("Status");
  }
  syncStatusCells_(sheet, row, cols, newStatus);
  SpreadsheetApp.flush();
  invalidateOrdersCache_();
  return buildAdminPayload_();
}

function archiveOrderRowToPastSales_(ss, sheet, headerRow, cols, row) {
  if (row <= headerRow || row > sheet.getLastRow()) throw new Error("Order row not found. Tap Sync.");
  const nameCol = cols.name || 3;
  const name = String(sheet.getRange(row, nameCol).getDisplayValue()).trim();
  if (!name) throw new Error("Order row is empty. Tap Sync.");

  const orderDate = cols.date ? String(sheet.getRange(row, cols.date).getDisplayValue()).trim() : "";
  const qty = cols.qty ? (Number(sheet.getRange(row, cols.qty).getValue()) || 1) : 1;
  const price = cols.price ? parseMoney_(sheet.getRange(row, cols.price).getValue()) : 0;
  const profit = cols.profit ? parseMoney_(sheet.getRange(row, cols.profit).getValue()) : 0;
  const note = cols.note ? String(sheet.getRange(row, cols.note).getDisplayValue()).trim() : "";
  const paidDate = Utilities.formatDate(new Date(), ss.getSpreadsheetTimeZone(), "yyyy-MM-dd");

  const photoMap = readPhotoMap_(ss);
  const photoUrl = photoMap.byName[name.toLowerCase()] || "";

  const pastSheet = getOrCreatePastSalesSheet_(ss);
  const newRow = pastSheet.getLastRow() + 1;
  pastSheet.getRange(newRow, 1, 1, 9).setValues([[paidDate, orderDate, "", name, qty, price, profit, note, "Paid"]]);
  pastSheet.getRange(newRow, 6, 1, 2).setNumberFormat("$#,##0.00");
  if (photoUrl && !String(photoUrl).toLowerCase().startsWith("data:")) {
    try { pastSheet.getRange(newRow, 3).setFormula('=IMAGE("' + String(photoUrl).replace(/=w\d+$/, "") + '")'); } catch (e) {}
  }

  const cell = sheet.getRange(row, nameCol);
  const merges = cell.getMergedRanges();
  const startRow = (merges && merges.length > 0) ? merges[0].getRow() : row;
  const numRows = (merges && merges.length > 0) ? (merges[0].getLastRow() - startRow + 1) : 1;
  sheet.deleteRows(startRow, numRows);
}

function reopenPastSale(password, pastRowNumber, expectedName) {
  requireAdmin_(password);
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const pastSheet = ss.getSheetByName(PAST_SALES_SHEET);
  if (!pastSheet) throw new Error("Past Sales sheet not found.");
  const row = Number(pastRowNumber);
  if (row < 2 || row > pastSheet.getLastRow()) throw new Error("Past sale row not found. Tap Sync.");

  const disp = pastSheet.getRange(row, 1, 1, 9).getDisplayValues()[0];
  const vals = pastSheet.getRange(row, 1, 1, 9).getValues()[0];
  const orderDate = String(disp[1] || disp[0] || "").trim();
  const name = String(disp[3] || "").trim();
  const qty = Number(vals[4]) || 1;
  const totalPrice = parseMoney_(vals[5]);
  const totalProfit = parseMoney_(vals[6]);
  const note = String(disp[7] || "").trim();

  if (expectedName && name.toLowerCase() !== String(expectedName).trim().toLowerCase()) {
    throw new Error("Row changed since last sync. Tap Sync.");
  }

  const salesInfo = findSalesSheet_(ss);
  const sheet = salesInfo.sheet;
  let cols = salesInfo.cols;
  if (cols.status === undefined) { cols.status = sheet.getLastColumn() + 1; sheet.getRange(salesInfo.headerRow, cols.status).setValue("Status"); }
  if (cols.note === undefined) { cols.note = sheet.getLastColumn() + 1; sheet.getRange(salesInfo.headerRow, cols.note).setValue("Note"); }

  const nextRow = findNextEmptyOrderRow_(sheet, salesInfo.headerRow, cols);
  if (cols.date) { const dc = sheet.getRange(nextRow, cols.date); if (!dc.getFormula()) dc.setValue(orderDate); }
  const photoMap = readPhotoMap_(ss);
  const photoUrl = photoMap.byName[name.toLowerCase()] || "";
  if (cols.picture && photoUrl && !String(photoUrl).toLowerCase().startsWith("data:")) {
    try { const pc = sheet.getRange(nextRow, cols.picture); if (!pc.getFormula()) pc.setFormula('=IMAGE("' + String(photoUrl).replace(/=w\d+$/, "") + '")'); } catch (e) {}
  }

  setCellSafe_(sheet.getRange(nextRow, cols.name), name);
  if (cols.qty) setCellSafe_(sheet.getRange(nextRow, cols.qty), qty);
  if (cols.price) sheet.getRange(nextRow, cols.price).setValue(totalPrice).setNumberFormat("$#,##0.00");
  if (cols.profit) sheet.getRange(nextRow, cols.profit).setValue(totalProfit).setNumberFormat("$#,##0.00");
  syncStatusCells_(sheet, nextRow, cols, "Delivered");
  if (cols.note && note) sheet.getRange(nextRow, cols.note).setValue(note);

  pastSheet.deleteRow(row);
  SpreadsheetApp.flush();
  invalidateOrdersCache_();
  return buildAdminPayload_();
}

function deletePastSaleRow(password, pastRowNumber, expectedName) {
  requireAdmin_(password);
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const pastSheet = ss.getSheetByName(PAST_SALES_SHEET);
  if (!pastSheet) return buildAdminPayload_();
  const row = Number(pastRowNumber);
  if (row >= 2 && row <= pastSheet.getLastRow()) {
    if (expectedName) {
      const actual = String(pastSheet.getRange(row, 4).getDisplayValue()).trim().toLowerCase();
      if (actual && actual !== String(expectedName).trim().toLowerCase()) throw new Error("Row changed since last sync. Tap Sync.");
    }
    pastSheet.deleteRow(row);
    SpreadsheetApp.flush();
  }
  return buildAdminPayload_();
}

function deleteOrderRow(password, rowNumber, expectedName) {
  requireAdmin_(password);
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const salesInfo = findSalesSheet_(ss);
  const sheet = salesInfo.sheet;
  const nameLower = sheet.getName().toLowerCase();
  if (nameLower.includes("database") || nameLower === PHOTO_MAP_SHEET.toLowerCase()) {
    throw new Error("Safety stop: refused to delete from " + sheet.getName());
  }
  const row = Number(rowNumber);
  if (row > salesInfo.headerRow && row <= sheet.getLastRow()) {
    const nameCol = salesInfo.cols.name || 3;
    const cell = sheet.getRange(row, nameCol);
    if (expectedName) {
      const actual = String(cell.getDisplayValue()).trim().toLowerCase();
      if (actual && actual !== String(expectedName).trim().toLowerCase()) throw new Error("Row changed since last sync. Tap Sync.");
    }
    const merges = cell.getMergedRanges();
    const startRow = (merges && merges.length > 0) ? merges[0].getRow() : row;
    const numRows = (merges && merges.length > 0) ? (merges[0].getLastRow() - startRow + 1) : 1;
    sheet.deleteRows(startRow, numRows);
    SpreadsheetApp.flush();
    invalidateOrdersCache_();
  }
  return buildAdminPayload_();
}

function uploadItemPhoto(password, rowNumber, itemName, itemCategory, base64DataUrl) {
  requireAdmin_(password);
  const parts = base64DataUrl.split(",");
  const mimeMatch = parts[0].match(/:(.*?);/);
  const mimeType = mimeMatch ? mimeMatch[1] : "image/jpeg";
  const bytes = Utilities.base64Decode(parts[1]);
  const safeName = (itemName || "item").replace(/[^a-z0-9]/gi, "_") + "_" + Date.now() + ".jpg";
  const blob = Utilities.newBlob(bytes, mimeType, safeName);

  const folder = getOrCreateFolder_(PHOTO_FOLDER_NAME);
  const file = folder.createFile(blob);
  file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);

  const displayUrl = "https://lh3.googleusercontent.com/d/" + file.getId() + "=w900";
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  savePhotoMapping_(ss, itemName, itemCategory, displayUrl);
  SpreadsheetApp.flush();
  invalidateAllCaches_();
  return buildAdminPayload_();
}

// ---------- Sheet Helpers ----------

function getOrCreatePastSalesSheet_(ss) {
  let sheet = ss.getSheetByName(PAST_SALES_SHEET);
  if (!sheet) {
    sheet = ss.insertSheet(PAST_SALES_SHEET);
    sheet.getRange(1, 1, 1, 9).setValues([["Paid Date", "Order Date", "Picture", "Name", "Qty", "Price", "Profit", "Note", "Status"]])
      .setFontWeight("bold").setBackground("#145365").setFontColor("#ffffff");
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function readPastSales_(ss, itemByName) {
  const sheet = ss.getSheetByName(PAST_SALES_SHEET);
  if (!sheet || sheet.getLastRow() < 2) return [];
  const range = sheet.getRange(2, 1, sheet.getLastRow() - 1, Math.max(9, sheet.getLastColumn()));
  const vals = range.getValues();
  const disp = range.getDisplayValues();
  const list = [];
  for (let i = 0; i < vals.length; i++) {
    const name = String(disp[i][3] || "").trim();
    if (!name) continue;
    const matched = itemByName[name.toLowerCase()];
    list.push({
      rowNumber: i + 2,
      paidDate: String(disp[i][0] || "").trim(),
      date: String(disp[i][1] || "").trim(),
      name: name,
      qty: Number(vals[i][4]) || 1,
      price: parseMoney_(vals[i][5]),
      profit: parseMoney_(vals[i][6]),
      note: String(disp[i][7] || "").trim(),
      status: "Paid",
      photoUrl: matched ? matched.photoUrl : "",
      category: matched ? matched.category : "Other"
    });
  }
  return list.reverse();
}

function getOrCreatePhotoMapSheet_(ss) {
  let sheet = ss.getSheetByName(PHOTO_MAP_SHEET);
  if (!sheet) {
    sheet = ss.insertSheet(PHOTO_MAP_SHEET);
    sheet.getRange(1, 1, 1, 3).setValues([["Category", "Item Name", "Photo URL"]]).setFontWeight("bold");
  }
  return sheet;
}

function readPhotoMap_(ss) {
  const map = { byKey: {}, byName: {} };
  const sheet = ss.getSheetByName(PHOTO_MAP_SHEET);
  if (!sheet || sheet.getLastRow() < 2) return map;
  const vals = sheet.getRange(2, 1, sheet.getLastRow() - 1, 3).getDisplayValues();
  vals.forEach(r => {
    const cat = String(r[0] || "").trim().toLowerCase();
    const name = String(r[1] || "").trim().toLowerCase();
    const url = String(r[2] || "").trim();
    if (!name || !url) return;
    map.byKey[cat + "||" + name] = url;
    if (!map.byName[name]) map.byName[name] = url;
  });
  return map;
}

function savePhotoMapping_(ss, itemName, itemCategory, url) {
  const sheet = getOrCreatePhotoMapSheet_(ss);
  const targetCat = String(itemCategory || "").trim();
  const targetName = String(itemName || "").trim();
  const lastRow = sheet.getLastRow();
  if (lastRow >= 2) {
    const vals = sheet.getRange(2, 1, lastRow - 1, 2).getDisplayValues();
    for (let i = 0; i < vals.length; i++) {
      const rCat = String(vals[i][0] || "").trim().toLowerCase();
      const rName = String(vals[i][1] || "").trim().toLowerCase();
      if (rName === targetName.toLowerCase() && (!targetCat || rCat === targetCat.toLowerCase())) {
        sheet.getRange(i + 2, 3).setValue(url);
        return;
      }
    }
  }
  sheet.appendRow([targetCat, targetName, url]);
}

function setCellSafe_(cell, value) {
  try { cell.setValue(value); } catch (e) { cell.clearDataValidations(); cell.setValue(value); }
}

function syncStatusCells_(sheet, row, cols, status) {
  if (cols.status) sheet.getRange(row, cols.status).setValue(status);
  const isComplete = ["Complete", "Delivered", "Paid"].indexOf(status) !== -1;
  const isDelivered = ["Delivered", "Paid"].indexOf(status) !== -1;
  if (cols.complete) setCellSafe_(sheet.getRange(row, cols.complete), isComplete ? "Done" : "");
  if (cols.delivered) setCellSafe_(sheet.getRange(row, cols.delivered), isDelivered ? "Done" : "");
}

function findDbSheet_(ss) {
  const sheets = ss.getSheets();
  const exact = sheets.find(s => s.getName().trim().toLowerCase() === DB_SHEET_NAME.toLowerCase());
  const byName = exact || sheets.find(s => s.getName().toLowerCase().includes("database"));
  const ordered = byName ? [byName, ...sheets.filter(s => s !== byName)] : sheets;
  for (let s of ordered) {
    const n = s.getName().toLowerCase();
    if (n.includes("sales") || n === PHOTO_MAP_SHEET.toLowerCase()) continue;
    const found = findHeaderRow_(s, ["artículo", "articulo", "cost"]);
    if (found && (found.cols.articulo || found.cols.cost)) return { sheet: s, headerRow: found.row, cols: found.cols };
  }
  throw new Error("Could not find the Database sheet.");
}

function findSalesSheet_(ss) {
  const sheets = ss.getSheets();
  const exact = sheets.find(s => s.getName().trim().toLowerCase() === SALES_SHEET_NAME.toLowerCase());
  const fallback = sheets.find(s => s.getName().toLowerCase().includes("sales tracker")) ||
                   sheets.find(s => s.getName().toLowerCase().includes("sales") && s.getName().toLowerCase() !== PAST_SALES_SHEET.toLowerCase());
  const first = exact || fallback;
  const ordered = first ? [first, ...sheets.filter(s => s !== first)] : sheets;
  for (let s of ordered) {
    const n = s.getName().toLowerCase();
    if (n.includes("database") || n === PHOTO_MAP_SHEET.toLowerCase() || n === PAST_SALES_SHEET.toLowerCase()) continue;
    const found = findHeaderRow_(s, ["qty", "profit", "complete"]);
    if (found && found.cols.qty && found.cols.profit) return { sheet: s, headerRow: found.row, cols: found.cols };
  }
  throw new Error("Could not find Sales Tracker sheet.");
}

function findHeaderRow_(sheet, requiredTokens) {
  const maxRows = Math.min(12, sheet.getLastRow() || 12);
  const maxCols = Math.max(1, sheet.getLastColumn());
  const values = sheet.getRange(1, 1, maxRows, maxCols).getDisplayValues();
  for (let r = 0; r < values.length; r++) {
    const rowLower = values[r].map(v => String(v).trim().toLowerCase());
    const hits = requiredTokens.filter(tok => rowLower.some(c => c === tok || c.includes(tok)));
    if (hits.length >= 2) {
      const cols = {};
      rowLower.forEach((h, idx) => {
        const col = idx + 1;
        if (h === "category") cols.category = col;
        else if (h === "picture") cols.picture = col;
        else if (h === "artículo" || h === "articulo") cols.articulo = col;
        else if (h === "size") cols.size = col;
        else if (h === "grams") cols.grams = col;
        else if (h === "print time") cols.printTime = col;
        else if (h === "cost") cols.cost = col;
        else if (h === "amigo") cols.amigo = col;
        else if (h === "regular") cols.regular = col;
        else if (h === "sold") cols.sold = col;
        else if (h === "price") cols.price = col;
        else if (h === "date") cols.date = col;
        else if (h === "name") cols.name = col;
        else if (h === "qty") cols.qty = col;
        else if (h === "profit") cols.profit = col;
        else if (h === "complete") cols.complete = col;
        else if (h === "delivered") cols.delivered = col;
        else if (h === "status") cols.status = col;
        else if (h === "note") cols.note = col;
      });
      return { row: r + 1, cols };
    }
  }
  return null;
}

function readItems_(sheet, headerRow, cols, photoMap) {
  const lastRow = sheet.getLastRow();
  if (lastRow <= headerRow) return [];
  const range = sheet.getRange(headerRow + 1, 1, lastRow - headerRow, sheet.getLastColumn());
  const vals = range.getValues();
  const items = [];
  const nameCounts = {};

  for (let i = 0; i < vals.length; i++) {
    const nm = cols.articulo ? String(vals[i][cols.articulo - 1]).trim().toLowerCase() : "";
    if (nm) nameCounts[nm] = (nameCounts[nm] || 0) + 1;
  }

  for (let i = 0; i < vals.length; i++) {
    const row = vals[i];
    const name = cols.articulo ? String(row[cols.articulo - 1]).trim() : "";
    if (!name) continue;
    const category = cols.category ? String(row[cols.category - 1]).trim() : "General";
    const lowerName = name.toLowerCase();
    const key = (category + "||" + name).toLowerCase();

    // ONLY match from Item Photos tab by Category+Name (never row number!)
    let photoUrl = photoMap.byKey[key] || "";
    if (!photoUrl && nameCounts[lowerName] === 1) {
      photoUrl = photoMap.byName[lowerName] || "";
    }

    const cost = cols.cost ? parseMoney_(row[cols.cost - 1]) : 0;
    const amigo = cols.amigo ? parseMoney_(row[cols.amigo - 1]) : 0;
    const regular = cols.regular ? parseMoney_(row[cols.regular - 1]) : 0;
    const price = cols.price ? parseMoney_(row[cols.price - 1]) : 0;
    items.push({
      rowNumber: headerRow + 1 + i,
      category: category,
      name: name,
      size: cols.size ? String(row[cols.size - 1]).trim() : "",
      grams: cols.grams ? String(row[cols.grams - 1]).trim() : "",
      time: cols.printTime ? String(row[cols.printTime - 1]).trim() : "",
      cost: cost,
      amigo: amigo,
      regular: regular,
      price: price || regular || 0,
      photoUrl: photoUrl
    });
  }
  return items;
}

function readOrders_(sheet, headerRow, cols, itemByName) {
  const lastRow = sheet.getLastRow();
  if (lastRow <= headerRow) return [];
  const range = sheet.getRange(headerRow + 1, 1, lastRow - headerRow, sheet.getLastColumn());
  const vals = range.getValues();
  const disp = range.getDisplayValues();
  const orders = [];
  for (let i = 0; i < vals.length; i++) {
    const name = cols.name ? String(disp[i][cols.name - 1]).trim() : "";
    if (!name) continue;
    const completeVal = cols.complete ? String(disp[i][cols.complete - 1]).trim().toLowerCase() : "";
    const deliveredVal = cols.delivered ? String(disp[i][cols.delivered - 1]).trim().toLowerCase() : "";
    let status = cols.status ? String(disp[i][cols.status - 1]).trim() : "";
    if (!status) {
      if (deliveredVal === "done" || deliveredVal === "yes" || deliveredVal === "x") status = "Delivered";
      else if (completeVal === "done" || completeVal === "yes" || completeVal === "x") status = "Complete";
      else status = "Queued";
    }
    const matched = itemByName[name.toLowerCase()];
    orders.push({
      rowNumber: headerRow + 1 + i,
      date: cols.date ? String(disp[i][cols.date - 1]).trim() : "",
      name: name,
      qty: cols.qty ? (Number(vals[i][cols.qty - 1]) || 1) : 1,
      price: cols.price ? parseMoney_(vals[i][cols.price - 1]) : 0,
      profit: cols.profit ? parseMoney_(vals[i][cols.profit - 1]) : 0,
      status: status,
      note: cols.note ? String(disp[i][cols.note - 1]).trim() : "",
      photoUrl: matched ? matched.photoUrl : "",
      category: matched ? matched.category : "Other"
    });
  }
  return orders.reverse();
}

function findNextEmptyOrderRow_(sheet, headerRow, cols) {
  const lastRow = Math.max(headerRow, sheet.getLastRow());
  const nameCol = cols.name || 3;
  const vals = sheet.getRange(1, nameCol, lastRow, 1).getDisplayValues();
  let lastFilledRow = headerRow;
  for (let r = lastRow - 1; r >= headerRow; r--) {
    if (String(vals[r][0]).trim() !== "") { lastFilledRow = r + 1; break; }
  }
  if (lastFilledRow === headerRow) return headerRow + 1;
  const merges = sheet.getRange(lastFilledRow, nameCol).getMergedRanges();
  let candidateRow = (merges && merges.length > 0) ? (merges[0].getLastRow() + 1) : (lastFilledRow + 1);
  const tMerges = sheet.getRange(candidateRow, nameCol).getMergedRanges();
  if (tMerges && tMerges.length > 0 && tMerges[0].getRow() < candidateRow) {
    candidateRow = tMerges[0].getLastRow() + 1;
  }
  return candidateRow;
}

function parseMoney_(v) {
  if (typeof v === "number") return isNaN(v) ? 0 : v;
  return parseFloat(String(v || "").replace(/[^0-9.-]/g, "")) || 0;
}

function getOrCreateFolder_(name) {
  const folders = DriveApp.getFoldersByName(name);
  return folders.hasNext() ? folders.next() : DriveApp.createFolder(name);
}
