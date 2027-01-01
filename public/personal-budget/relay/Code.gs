/**
 * Personal Budget balance relay (Google Apps Script, runs on Pedro's own Google account).
 *
 * Holds the Plaid keys and bank access tokens in Script Properties, which only the owner can
 * see. The app asks it for balances with a shared key and gets back balances only: no
 * transactions, no account numbers beyond the last 4 digits, never any token or secret.
 *
 * Script Properties (Project Settings -> Script Properties), set by hand:
 *   PLAID_CLIENT_ID, PLAID_SECRET, PLAID_ENV ("sandbox" or "production")
 * Set by the functions below: APP_KEY, ITEMS, PENDING_LINK_TOKEN
 *
 * Run from the editor, in order: makeAppKey, startBankLink (once per bank; startInvestmentLink
 * for Robinhood), finishBankLink after each sign-in, then listAccounts to check.
 *
 * Cost: made for Plaid's free Trial plan (10 bank connections). It reads Plaid's stored
 * balances (free) and asks the bank live only when you pull down to refresh, at most every
 * 5 minutes. Bank transactions come from Plaid's Transactions sync, which the Trial includes;
 * the Google Sheet stays for your own notes, categories, bills and cash.
 */

var LIVE_CACHE_SECONDS = 300; // a live bank check at most every 5 minutes
var CACHED_CACHE_SECONDS = 600; // Plaid's stored balances at most every 10 minutes

function props_() {
  return PropertiesService.getScriptProperties();
}

function plaidBase_() {
  var env = (props_().getProperty("PLAID_ENV") || "sandbox").trim();
  return env === "production" ? "https://production.plaid.com" : "https://sandbox.plaid.com";
}

function plaid_(path, body) {
  var p = props_();
  var payload = Object.assign({ client_id: p.getProperty("PLAID_CLIENT_ID"), secret: p.getProperty("PLAID_SECRET") }, body);
  var response = UrlFetchApp.fetch(plaidBase_() + path, {
    method: "post",
    contentType: "application/json",
    payload: JSON.stringify(payload),
    muteHttpExceptions: true,
  });
  var data = JSON.parse(response.getContentText() || "{}");
  if (response.getResponseCode() >= 300) {
    // Plaid's error code only; never echo the request, which holds the secret.
    throw new Error(data.error_code || "PLAID_HTTP_" + response.getResponseCode());
  }
  return data;
}

function items_() {
  return JSON.parse(props_().getProperty("ITEMS") || "[]");
}

// ---------- One-time setup, run from the Apps Script editor ----------

/** Makes the shared key the app uses. Copy it from the log into the app's Settings. */
function makeAppKey() {
  var key = Utilities.getUuid().replace(/-/g, "") + Utilities.getUuid().replace(/-/g, "");
  props_().setProperty("APP_KEY", key);
  Logger.log("App key (type it into Personal Budget > Settings > Relay key): " + key);
}

function startLink_(products, accessToken) {
  var request = {
    user: { client_user_id: "personal-budget-owner" },
    client_name: "Personal Budget",
    country_codes: ["US"],
    language: "en",
    hosted_link: {},
  };
  // Update mode signs in again on an existing connection, so it doesn't use up a free slot.
  if (accessToken) request.access_token = accessToken;
  else request.products = products;
  var data = plaid_("/link/token/create", request);
  props_().setProperty("PENDING_LINK_TOKEN", data.link_token);
  props_().setProperty("PENDING_LINK_MODE", accessToken ? "update" : "new");
  if (!data.hosted_link_url) throw new Error("Plaid did not return a sign-in page. Hosted Link may need to be turned on for your Plaid account.");
  Logger.log("Open this page and sign in to your bank (link works for 4 hours): " + data.hosted_link_url);
  return data.hosted_link_url;
}

/** Bank accounts (checking, savings): Wintrust, Ally. */
function startBankLink() {
  return startLink_(["transactions"]);
}

/** Brokerage accounts: Robinhood. */
function startInvestmentLink() {
  return startLink_(["investments"]);
}

/**
 * When the app says a bank needs a new sign-in: run fixWintrust, fixAlly or fixRobinhood,
 * open the page from the log, sign in, then run finishBankLink.
 * Plaid's free Trial counts every new connection, even deleted ones, so fix the existing one.
 */
function fixBankLink(bankName) {
  var name = String(bankName || "").toLowerCase();
  var item = items_().filter(function (i) { return name && i.institution.toLowerCase().indexOf(name) >= 0; })[0];
  if (!item) throw new Error("No connected bank matches \"" + bankName + "\". Run listBanks to see their names.");
  return startLink_(null, item.access_token);
}

/** One-click versions for the editor's Run button. */
function fixWintrust() { return fixBankLink("Wintrust"); }
function fixAlly() { return fixBankLink("Ally"); }
function fixRobinhood() { return fixBankLink("Robinhood"); }

/** Names of the connected banks. */
function listBanks() {
  var names = items_().map(function (i) { return i.institution || i.item_id; });
  Logger.log(names.length ? names.join(", ") : "No banks connected yet.");
  return names;
}

/** After you finish the Plaid sign-in page, run this to save the bank connection. */
function finishBankLink() {
  var token = props_().getProperty("PENDING_LINK_TOKEN");
  if (!token) throw new Error("Run startBankLink first.");
  if (props_().getProperty("PENDING_LINK_MODE") === "update") {
    // The connection already exists; signing in again was all it needed.
    props_().deleteProperty("PENDING_LINK_TOKEN");
    props_().deleteProperty("PENDING_LINK_MODE");
    CacheService.getScriptCache().removeAll(["balances:cached", "balances:live"]);
    Logger.log("Signed in again. Pull down in the app to refresh.");
    return;
  }
  var data = plaid_("/link/token/get", { link_token: token });
  var added = [];
  (data.link_sessions || []).forEach(function (session) {
    ((session.results && session.results.item_add_results) || []).forEach(function (result) {
      var exchanged = plaid_("/item/public_token/exchange", { public_token: result.public_token });
      added.push({
        item_id: exchanged.item_id,
        access_token: exchanged.access_token,
        institution: (result.institution && result.institution.name) || "",
      });
    });
  });
  if (!added.length) throw new Error("No finished sign-in yet. Finish the Plaid page, then run this again.");
  var items = items_().filter(function (item) {
    return !added.some(function (a) { return a.item_id === item.item_id; });
  });
  props_().setProperty("ITEMS", JSON.stringify(items.concat(added)));
  props_().deleteProperty("PENDING_LINK_TOKEN");
  props_().deleteProperty("PENDING_LINK_MODE");
  CacheService.getScriptCache().removeAll(["balances:cached", "balances:live"]);
  Logger.log("Connected: " + added.map(function (a) { return a.institution || a.item_id; }).join(", "));
}

/** Shows what the app will receive, to check the setup. */
function listAccounts() {
  Logger.log(JSON.stringify(balances_("cached"), null, 2));
}

// ---------- Balances ----------

function shapeAccounts_(institution, accounts) {
  return (accounts || []).map(function (a) {
    var b = a.balances || {};
    return {
      institution: institution,
      name: a.name || a.official_name || "",
      mask: a.mask || "",
      type: a.type || "",
      subtype: a.subtype || "",
      available: b.available == null ? null : b.available,
      current: b.current == null ? null : b.current,
    };
  });
}

function balances_(mode) {
  var cache = CacheService.getScriptCache();
  var cacheKey = "balances:" + mode;
  var hit = cache.get(cacheKey);
  if (hit) return JSON.parse(hit);
  var accounts = [];
  var errors = [];
  items_().forEach(function (item) {
    try {
      var data;
      if (mode === "live") {
        try {
          data = plaid_("/accounts/balance/get", { access_token: item.access_token });
        } catch (liveError) {
          // Brokerages may not offer a live check: fall back to the stored balance.
          data = plaid_("/accounts/get", { access_token: item.access_token });
        }
      } else {
        data = plaid_("/accounts/get", { access_token: item.access_token });
      }
      accounts = accounts.concat(shapeAccounts_(item.institution, data.accounts));
    } catch (error) {
      errors.push({ institution: item.institution, error: String(error.message || error) });
    }
  });
  var result = { ok: true, mode: mode, fetchedAt: new Date().toISOString(), accounts: accounts, errors: errors };
  cache.put(cacheKey, JSON.stringify(result), mode === "live" ? LIVE_CACHE_SECONDS : CACHED_CACHE_SECONDS);
  return result;
}

// ---------- Transactions (2.7.0) ----------

var SYNC_PAGES = 10; // up to 5,000 changes per bank per call; the rest come next time
var QUIET_ERRORS = ["PRODUCTS_NOT_SUPPORTED", "PRODUCT_NOT_READY", "NO_INVESTMENT_ACCOUNTS"];

function shapeTransaction_(t, masks) {
  var pfc = t.personal_finance_category || {};
  return {
    id: t.transaction_id,
    date: t.date,
    amount: t.amount, // Plaid's sign: positive is money out
    merchant: t.merchant_name || t.name || "",
    category: pfc.primary || "",
    // 2.10.1: the app maps these to his categories only when Plaid is sure, and shows the logo.
    detailed: pfc.detailed || "",
    confidence: pfc.confidence_level || "",
    logo: t.logo_url || ((t.counterparties || [])[0] || {}).logo_url || "",
    pending: Boolean(t.pending),
    mask: masks[t.account_id] || "",
  };
}

function syncItem_(item, cursor) {
  var masks = {};
  var added = [];
  var modified = [];
  var removed = [];
  var next = cursor || "";
  for (var page = 0; page < SYNC_PAGES; page += 1) {
    var request = { access_token: item.access_token, count: 500 };
    if (next) request.cursor = next;
    var data = plaid_("/transactions/sync", request);
    (data.accounts || []).forEach(function (a) { masks[a.account_id] = a.mask || ""; });
    added = added.concat(data.added || []);
    modified = modified.concat(data.modified || []);
    removed = removed.concat((data.removed || []).map(function (r) { return r.transaction_id; }));
    next = data.next_cursor || next;
    if (!data.has_more) break;
  }
  if (!Object.keys(masks).length && (added.length || modified.length)) {
    (plaid_("/accounts/get", { access_token: item.access_token }).accounts || []).forEach(function (a) {
      masks[a.account_id] = a.mask || "";
    });
  }
  return {
    item_id: item.item_id,
    institution: item.institution,
    cursor: next,
    added: added.map(function (t) { return shapeTransaction_(t, masks); }),
    modified: modified.map(function (t) { return shapeTransaction_(t, masks); }),
    removed: removed,
  };
}

/**
 * Changes since the app's last read, per bank. The app keeps the cursors, so a reply it
 * never got is simply sent again next time: nothing is lost on the way.
 */
function transactions_(cursors) {
  var items = [];
  var errors = [];
  items_().forEach(function (item) {
    var start = (cursors && cursors[item.item_id]) || "";
    try {
      try {
        items.push(syncItem_(item, start));
      } catch (error) {
        // Plaid asks to start the page run again if data changed while paging.
        if (String(error.message) !== "TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION") throw error;
        items.push(syncItem_(item, start));
      }
    } catch (error) {
      var code = String(error.message || error);
      if (QUIET_ERRORS.indexOf(code) < 0) errors.push({ institution: item.institution, error: code });
    }
  });
  return { ok: true, mode: "transactions", fetchedAt: new Date().toISOString(), items: items, errors: errors };
}

function json_(value) {
  return ContentService.createTextOutput(JSON.stringify(value)).setMimeType(ContentService.MimeType.JSON);
}

/** The app posts {"key", "mode": "cached" | "live" | "transactions", "cursors"} as plain text. */
function doPost(e) {
  var body = {};
  try {
    body = JSON.parse((e && e.postData && e.postData.contents) || "{}");
  } catch (ignored) {
    return json_({ ok: false, error: "bad_request" });
  }
  var appKey = props_().getProperty("APP_KEY");
  if (!appKey || body.key !== appKey) {
    Utilities.sleep(500); // slows down guessing
    return json_({ ok: false, error: "unauthorized" });
  }
  try {
    if (body.mode === "transactions") return json_(transactions_(body.cursors || {}));
    if (body.mode === "sheetRead") return json_(sheetRead_());
    if (body.mode === "sheetWrite") return json_(sheetWrite_(body.tabs || {}));
    return json_(balances_(body.mode === "live" ? "live" : "cached"));
  } catch (error) {
    return json_({ ok: false, error: String(error.message || error) });
  }
}

// ---------- Sheet sync (2.19.4). Runs as Pedro, so no hourly Google token. ----------

var SHEET_ID = "1VpJtj9-n2jE6gqJ_T9qewp5J0PL772U3BNDhaemqvFY";
var SYNC_TABS = ["Debts", "Bills", "BillPayments", "Settings", "Balances"];
var TAB_HEADERS = {
  Debts: ["id", "name", "collector", "status", "balance", "paid", "settlementOffer", "paymentAmount", "frequency", "apr", "nextDueDate", "offerDeadline", "category", "notes", "negotiationStatus", "negotiationStage", "confirmationNumber", "targetPercent", "updatedAt", "deleted"],
  Bills: ["id", "name", "category", "frequency", "amount", "due", "match", "autopay", "manual", "active", "logoId", "updatedAt", "deleted"],
  BillPayments: ["id", "billId", "billName", "month", "dueDate", "kind", "amount", "txRow", "txMerchant", "note", "updatedAt", "deleted"],
  Settings: ["id", "key", "value", "updatedAt", "deleted"],
  Balances: ["id", "accountId", "institution", "name", "mask", "kind", "available", "current", "buyingPower", "countInCash", "updatedAt", "deleted", "source", "balance", "type"],
};

function sheetBook_() {
  return SpreadsheetApp.openById(SHEET_ID);
}

function cellText_(value) {
  if (value === null || value === undefined || value === "") return "";
  if (Object.prototype.toString.call(value) === "[object Date]") return value.toISOString();
  if (value === true) return "TRUE";
  if (value === false) return "FALSE";
  return String(value);
}

function sheetValues_(sheet) {
  var lastRow = sheet.getLastRow();
  var lastCol = Math.max(sheet.getLastColumn(), 1);
  if (lastRow < 1) return [];
  return sheet.getRange(1, 1, lastRow, lastCol).getDisplayValues().map(function (row) {
    return row.map(cellText_);
  });
}

function sheetRead_() {
  var book = sheetBook_();
  var tabs = {};
  SYNC_TABS.forEach(function (name) {
    var sheet = book.getSheetByName(name);
    tabs[name] = sheet ? sheetValues_(sheet) : [];
  });
  return { ok: true, tabs: tabs };
}

function headerIndex_(header, name) {
  var want = String(name).toLowerCase();
  for (var i = 0; i < header.length; i++) if (String(header[i]).trim().toLowerCase() === want) return i;
  return -1;
}

function ensureHeader_(sheet, wanted) {
  var lastCol = Math.max(sheet.getLastColumn(), 1);
  var header = sheet.getLastRow() < 1 ? [] : sheet.getRange(1, 1, 1, lastCol).getValues()[0];
  var changed = false;
  wanted.forEach(function (name) {
    if (headerIndex_(header, name) < 0) {
      header.push(name);
      changed = true;
    }
  });
  if (changed || sheet.getLastRow() < 1) sheet.getRange(1, 1, 1, header.length).setValues([header]);
  return header;
}

function stampMs_(value) {
  var ms = Date.parse(value || "");
  return isFinite(ms) ? ms : 0;
}

/** Last-write-wins upsert by id. Never opens Budgets. */
function sheetWrite_(tabs) {
  if (tabs.Budgets) throw new Error("Budgets is not written");
  var book = sheetBook_();
  SYNC_TABS.forEach(function (name) {
    var incoming = tabs[name];
    if (!incoming) return;
    var sheet = book.getSheetByName(name) || book.insertSheet(name);
    var header = ensureHeader_(sheet, TAB_HEADERS[name]);
    var values = sheetValues_(sheet);
    var idAt = headerIndex_(header, "id");
    var updatedAt = headerIndex_(header, "updatedAt");
    if (idAt < 0) throw new Error(name + " has no id column");
    var rows = incoming.rows || [];
    rows.forEach(function (row) {
      var next = header.map(function (column, index) {
        var sourceAt = incoming.header ? headerIndex_(incoming.header, column) : index;
        return sourceAt >= 0 && row[sourceAt] != null ? row[sourceAt] : "";
      });
      var id = String(next[idAt] == null ? "" : next[idAt]).trim();
      if (!id) return;
      var found = -1;
      for (var r = 1; r < values.length; r++) {
        if (String(values[r][idAt] || "").trim() === id) { found = r; break; }
      }
      if (found < 0) {
        sheet.appendRow(next);
        values.push(next);
        return;
      }
      var incomingAt = stampMs_(updatedAt >= 0 ? next[updatedAt] : "");
      var sheetAt = stampMs_(updatedAt >= 0 ? values[found][updatedAt] : "");
      if (incomingAt > sheetAt) {
        sheet.getRange(found + 1, 1, 1, next.length).setValues([next]);
        values[found] = next;
      }
    });
  });
  return sheetRead_();
}

/** Opening the URL in a browser shows only that it runs; no data without the key. */
function doGet() {
  return ContentService.createTextOutput("Personal Budget relay is running.");
}
