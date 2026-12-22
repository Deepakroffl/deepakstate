/**
 * Sends new rows of a Google Sheet to DeepakState.
 * Setup: docs/INTEGRATIONS.md. Row 1 must hold headings; a "DeepakState" status column is added.
 * Script Properties: DS_ENDPOINT, DS_KEY_ID, DS_SECRET, SHEET_NAME.
 */
var COLUMNS = {
  'name': 'name', 'full name': 'name', 'phone': 'phone', 'mobile': 'phone', 'email': 'email', 'location': 'location',
  'source': 'source', 'lead id': 'external_id', 'date': 'received_at', 'landing page url': 'landing_url',
  'utm source': 'utm_source', 'utm medium': 'utm_medium', 'utm campaign': 'utm_campaign', 'utm term': 'utm_term', 'utm content': 'utm_content'
};

function sendNewRows() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return;
  try {
    var props = PropertiesService.getScriptProperties();
    var sheet = SpreadsheetApp.getActive().getSheetByName(props.getProperty('SHEET_NAME'));
    var data = sheet.getDataRange().getValues();
    var headers = data[0].map(String);
    var statusCol = headers.indexOf('DeepakState');
    if (statusCol === -1) {
      statusCol = headers.length;
      sheet.getRange(1, statusCol + 1).setValue('DeepakState');
    }
    var zone = SpreadsheetApp.getActive().getSpreadsheetTimeZone();
    var started = Date.now();
    for (var r = 1; r < data.length && Date.now() - started < 240000; r++) {
      var status = String(data[r][statusCol] || '');
      if (status.indexOf('sent') === 0 || status.indexOf('rejected') === 0) continue;
      var body = { custom: {} };
      headers.forEach(function (h, c) {
        if (c === statusCol || data[r][c] === '') return;
        var value = data[r][c];
        if (value instanceof Date) value = Utilities.formatDate(value, zone, "yyyy-MM-dd'T'HH:mm:ssXXX");
        var field = COLUMNS[h.trim().toLowerCase()];
        if (field) body[field] = String(value);
        else body.custom[h] = String(value).slice(0, 2000);
      });
      if (!body.name) continue;
      var result = post_(props, body, 'sheet:' + sheet.getSheetId() + ':' + (body.external_id || digest_(JSON.stringify(body))));
      sheet.getRange(r + 1, statusCol + 1).setValue(result);
    }
  } finally {
    lock.releaseLock();
  }
}

function post_(props, body, idempotencyKey) {
  var raw = JSON.stringify(body);
  var timestamp = String(Math.floor(Date.now() / 1000));
  var signature = Utilities.computeHmacSha256Signature(timestamp + '.' + raw, props.getProperty('DS_SECRET'), Utilities.Charset.UTF_8)
    .map(function (b) { return ('0' + (b & 255).toString(16)).slice(-2); }).join('');
  var res = UrlFetchApp.fetch(props.getProperty('DS_ENDPOINT'), {
    method: 'post', contentType: 'application/json; charset=utf-8', payload: raw, muteHttpExceptions: true,
    headers: { 'X-DS-Key': props.getProperty('DS_KEY_ID'), 'X-DS-Timestamp': timestamp, 'X-DS-Signature': signature, 'Idempotency-Key': idempotencyKey }
  });
  var code = res.getResponseCode();
  if (code === 200 || code === 201) return 'sent ' + new Date().toISOString();
  if (code === 400) return 'rejected: ' + JSON.parse(res.getContentText()).error.message;
  return 'retry (HTTP ' + code + ')';
}

function digest_(text) {
  return Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, text, Utilities.Charset.UTF_8));
}

/** Run once: checks the sheet every 5 minutes. */
function installTrigger() {
  ScriptApp.newTrigger('sendNewRows').timeBased().everyMinutes(5).create();
}
