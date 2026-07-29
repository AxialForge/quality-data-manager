'use strict';
// exceljs is required lazily (inside readQcForm) so the import orchestration in
// importBatch.js can be unit-tested in plain node without pulling in the full
// workbook engine.
let ExcelJS = null;

/**
 * Read the configured sheet (default "QC Form") from a daily file and return
 * raw rows (row 1 is the header). Column positions A-I map to the 9 fields.
 * Raw cell values are preserved so the date/time parser sees exactly what the
 * operator entered.
 *
 * @param {string|Buffer} source  file path or buffer
 * @param {object} rules          config (sourceSheetName, columns)
 * @returns {Promise<{sheet:string, rows:Array<object>}>}
 */
async function readQcForm(source, rules) {
  if (!ExcelJS) ExcelJS = require('exceljs');
  const wb = new ExcelJS.Workbook();
  if (Buffer.isBuffer(source)) await wb.xlsx.load(source);
  else await wb.xlsx.readFile(source);

  const sheetName = rules.sourceSheetName || 'QC Form';
  const ws = wb.getWorksheet(sheetName) || wb.worksheets[0];
  if (!ws) return { sheet: null, rows: [] };

  const cols = rules.columns || [
    'Date', 'Time', 'Shift', 'Forge Order', 'Press Line',
    'Part Number', 'Heat Code', 'Initials', 'Notes'
  ];

  const rows = [];
  const lastRow = ws.actualRowCount || ws.rowCount;
  for (let r = 2; r <= lastRow; r++) {
    const row = ws.getRow(r);
    const rec = {};
    cols.forEach((name, i) => {
      const cell = row.getCell(i + 1);
      rec[name] = cell && cell.value !== null && cell.value !== undefined ? cell.value : '';
    });
    // Match the macro's "count filled rows in column A" behaviour: stop at the
    // first row whose Date cell is empty.
    const dateEmpty = rec.Date === '' || rec.Date === null || rec.Date === undefined;
    if (dateEmpty) {
      const allEmpty = cols.every((n) => rec[n] === '' || rec[n] === null || rec[n] === undefined);
      if (allEmpty) break;
    }
    rec._sourceRow = r;
    rows.push(rec);
  }
  return { sheet: ws.name, rows };
}

module.exports = { readQcForm };
