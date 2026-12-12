// Google Apps Script logger for MoodMovieBot Login_Records
// Deploy as Web App: Execute as "Me", Who has access: "Anyone"

const SPREADSHEET_ID = "YOUR_GOOGLE_SHEET_ID";
const EXPECTED_SECRET = "PASTE_GOOGLE_SHEETS_WEBHOOK_SECRET_HERE"; // Match GOOGLE_SHEETS_WEBHOOK_SECRET in .env

function doPost(e) {
  try {
    const body = JSON.parse(e.postData.contents || "{}");
    if (EXPECTED_SECRET && body.secret !== EXPECTED_SECRET) {
      return ContentService.createTextOutput(JSON.stringify({ ok: false, error: "Forbidden" }))
        .setMimeType(ContentService.MimeType.JSON);
    }

    const ss = SpreadsheetApp.openById(body.spreadsheetId || SPREADSHEET_ID);
    const sheet = ss.getSheetByName(body.sheetName || "Login_Records") || ss.getSheets()[0];

    if (body.action === "logout" && body.loginId) {
      const ids = sheet.getRange(1, 1, sheet.getLastRow(), 1).getValues();
      for (let i = 1; i < ids.length; i++) {
        if (String(ids[i][0]) === String(body.loginId)) {
          sheet.getRange(i + 1, 9).setValue("Signed Out");
          break;
        }
      }
      return ContentService.createTextOutput(JSON.stringify({ ok: true }))
        .setMimeType(ContentService.MimeType.JSON);
    }

    if (Array.isArray(body.row) && body.row.length > 0) {
      sheet.appendRow(body.row);
    }

    return ContentService.createTextOutput(JSON.stringify({ ok: true }))
      .setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService.createTextOutput(JSON.stringify({ ok: false, error: String(err) }))
      .setMimeType(ContentService.MimeType.JSON);
  }
}
