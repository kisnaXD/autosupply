// extension/content/detector-inventory.js
// Last updated: 2026-01 goal → robust Google Sheets published parsing + visual debug

window.detectAndHighlightInventory = function () {
    const result = {
        success: false,
        items: [],
        source: 'none',
        message: 'No inventory detected',
        tableElement: null,
        columnIndices: {}
    };

    // ── Helper: is this most likely a published Google Sheet? ──
    const isGooglePublishedSheet = () =>
        location.href.includes('docs.google.com/spreadsheets') &&
        (location.href.includes('/pubhtml') || document.querySelector('meta[name="google-sheet-id"]'));

    if (!isGooglePublishedSheet()) {
        result.message = 'Not detected as classic published Google Sheet';
        return result;
    }

    // ── Find the main data table ──
    const tables = [...document.querySelectorAll('table')].filter(t => t.rows.length >= 3);

    if (tables.length === 0) {
        result.message = 'No tables with ≥3 rows found';
        return result;
    }

    // Heuristic: biggest table by cell count (very common pattern in pubhtml)
    const mainTable = tables.reduce((max, curr) => {
        const currScore = curr.rows.length * (curr.rows[0]?.cells.length || 0);
        const maxScore = max.rows.length * (max.rows[0]?.cells.length || 0);
        return currScore > maxScore ? curr : max;
    }, tables[0]);

    // ── Parse headers (first row) ──
    const headerRow = mainTable.rows[0];
    const headers = [...headerRow.cells].map(cell =>
        cell.textContent.trim().toLowerCase().replace(/\s+/g, ' ')
    );

    // More realistic keyword sets (2025-2026 real sheets)
    const keywords = {
        name: ['item', 'part', 'product', 'description', 'name', 'material', 'sku', 'code', 'part number', 'pn', 'item desc'],
        qty: ['qty', 'quantity', 'qtd', 'need', 'required', 'order qty', 'to order', 'amount', 'units'],
        budget: ['budget', 'target price', 'max price', 'price limit', 'cap', 'est price', 'budget usd', 'target usd']
    };

    const colMap = {};
    Object.keys(keywords).forEach(key => {
        for (let i = 0; i < headers.length; i++) {
            for (const kw of keywords[key]) {
                if (headers[i].includes(kw)) {
                    colMap[key] = i;
                    break;
                }
            }
        }
    });

    if (!colMap.name || !colMap.qty) {
        result.message = 'Could not reliably find "name/part" and "quantity" columns';
        return result;
    }

    // ── Parse rows ──
    const items = [];
    for (let i = 1; i < mainTable.rows.length; i++) {
        const row = mainTable.rows[i];
        const cells = [...row.cells];

        const nameCell = cells[colMap.name];
        const qtyCell = cells[colMap.qty];

        if (!nameCell || !qtyCell) continue;

        let name = nameCell.textContent.trim();
        let qtyStr = qtyCell.textContent.trim().replace(/[^0-9.,-]/g, '').replace(',', '.');

        if (name.length < 2 || !qtyStr) continue;

        const quantity = parseFloat(qtyStr);
        if (isNaN(quantity) || quantity <= 0) continue;

        const item = { name, quantity };

        // Optional budget/target price
        if (colMap.budget !== undefined) {
            const budgetCell = cells[colMap.budget];
            if (budgetCell) {
                let priceStr = budgetCell.textContent.trim()
                    .replace(/[^0-9.,$€£¥-]/g, '')
                    .replace(',', '.');
                const budget = parseFloat(priceStr);
                if (!isNaN(budget)) item.budget = budget;
            }
        }

        items.push(item);
    }

    if (items.length === 0) {
        result.message = 'Found table but no valid items after parsing';
        return result;
    }

    // ── Success! ──
    result.success = true;
    result.items = items;
    result.source = 'google-sheets-published';
    result.message = `Found ${items.length} valid procurement items`;
    result.tableElement = mainTable;
    result.columnIndices = colMap;

    // ── Visual feedback (very important for debugging) ──
    highlightInventory(mainTable, colMap, items.length);

    return result;
};

function highlightInventory(table, colMap, itemCount) {
    // Big outline around whole table
    table.style.outline = '4px solid #00cc99';
    table.style.outlineOffset = '4px';
    table.style.backgroundColor = 'rgba(0, 204, 153, 0.08)';

    // Color header cells
    const header = table.rows[0];
    Object.entries(colMap).forEach(([type, idx]) => {
        const cell = header.cells[idx];
        if (cell) {
            const colors = {
                name: '#0066cc',
                qty: '#cc6600',
                budget: '#9900cc'
            };
            cell.style.backgroundColor = colors[type] + '33';
            cell.style.border = '2px solid ' + colors[type];
            cell.style.fontWeight = 'bold';
        }
    });

    // Small label
    const label = document.createElement('div');
    label.textContent = `AutoSupply detected ${itemCount} items`;
    label.style.position = 'absolute';
    label.style.background = '#00cc99';
    label.style.color = 'white';
    label.style.padding = '6px 12px';
    label.style.borderRadius = '4px';
    label.style.fontWeight = 'bold';
    label.style.zIndex = '9999';
    label.style.boxShadow = '0 2px 8px rgba(0,0,0,0.4)';
    label.style.pointerEvents = 'none';

    const rect = table.getBoundingClientRect();
    label.style.top = (rect.top + window.scrollY - 40) + 'px';
    label.style.left = (rect.left + window.scrollX + 20) + 'px';

    document.body.appendChild(label);

    // Auto-remove after 12 seconds
    setTimeout(() => label.remove(), 12000);
}