require('dotenv').config();
const express = require('express');
const Papa = require('papaparse');
const playwright = require('playwright');
const fetch = (...args) => import('node-fetch').then(({ default: fetch }) => fetch(...args));

const PDFDocument = require('pdfkit');
const nodemailer = require('nodemailer');
const fs = require('fs');
const path = require('path');

const app = express();
app.use(express.json({ limit: '50mb' }));

const GROQ_API_KEY = process.env.GROQ_API_KEY;
const MODEL_EXTRACTION = 'llama-3.1-8b-instant';
const MODEL_REASONING = 'llama-3.3-70b-versatile';
const MODEL_EMAIL = 'llama-3.1-8b-instant';

// Configurable limit for maximum items to reorder at once
const MAX_REORDER_ITEMS = 7;

if (!GROQ_API_KEY) {
  console.error('GROQ_API_KEY not found in .env');
  process.exit(1);
}

const callGroq = async (messages, model) => {
  console.log(`[GROQ] Calling model: ${model}`);
  const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${GROQ_API_KEY}`
    },
    body: JSON.stringify({
      model,
      messages,
      temperature: 0.15,
      max_tokens: 4096
    })
  });

  const data = await response.json();
  if (!data.choices?.[0]?.message?.content) {
    console.error('[GROQ] API error:', data.error || data);
    throw new Error(`Groq API error: ${JSON.stringify(data.error || data)}`);
  }

  console.log('[GROQ] Response received (first 200 chars):', data.choices[0].message.content.substring(0, 200));
  return data.choices[0].message.content.trim();
};

// Helper to clean JSON from markdown code blocks
const cleanJsonResponse = (text) => {
  let cleaned = text.trim();

  // Remove markdown code blocks (```json ... ``` or ``` ... ```)
  if (cleaned.startsWith('```')) {
    // Remove opening ``` (with optional language specifier)
    cleaned = cleaned.replace(/^```(?:json)?\s*\n?/, '');
    // Remove closing ```
    cleaned = cleaned.replace(/\n?```\s*$/, '');
  }

  return cleaned.trim();
};

const mailTransporter = nodemailer.createTransport({
  host: 'smtp.gmail.com',
  port: 587,
  secure: false,
  auth: {
    user: process.env.MAIL_USER,
    pass: process.env.MAIL_PASS
  }
});

function generatePurchaseOrderPDF(approval, companyInfo = {}) {
  const dir = path.join(__dirname, 'tmp');
  fs.mkdirSync(dir, { recursive: true });

  const poNumber = `PO-${approval.sku}-${Date.now()}`;
  const filePath = path.join(dir, `${poNumber}.pdf`);
  const doc = new PDFDocument({ margin: 50, size: 'A4' });
  doc.pipe(fs.createWriteStream(filePath));

  // Colors
  const primaryColor = '#1a365d';
  const accentColor = '#2b6cb0';
  const lightGray = '#f7fafc';
  const borderColor = '#e2e8f0';
  const textColor = '#2d3748';

  // Company details from onboarding (or defaults)
  const companyName = companyInfo.name || 'AutoSupply Industries';
  const companyAddress = companyInfo.address || 'Industrial Estate, Sector 5';
  const companyCity = companyInfo.city || 'Bengaluru, KA 560001';
  const companyPhone = companyInfo.phone || '+91 98765 43210';

  // ==================== HEADER ====================
  doc.rect(0, 0, doc.page.width, 120).fill(primaryColor);

  doc
    .fillColor('#ffffff')
    .fontSize(16)
    .font('Helvetica-Bold')
    .text(companyName, 50, 40);

  doc
    .fontSize(8)
    .font('Helvetica')
    .text(companyAddress, 50, 60)
    .text(companyCity, 50, 71)
    .text(`Phone: ${companyPhone}`, 50, 82);

  doc
    .fontSize(28)
    .font('Helvetica-Bold')
    .text('PURCHASE ORDER', 300, 45, { align: 'right', width: 200 });

  // ==================== PO INFO BOX ====================
  const poInfoY = 140;

  doc
    .rect(doc.page.width - 200, poInfoY, 150, 80)
    .lineWidth(1)
    .stroke(borderColor);

  doc
    .fillColor(textColor)
    .fontSize(10)
    .font('Helvetica-Bold')
    .text('PO Number:', doc.page.width - 190, poInfoY + 8)
    .font('Helvetica')
    .fontSize(8)
    .fillColor(accentColor)
    .text(poNumber, doc.page.width - 190, poInfoY + 20);

  doc
    .fillColor(textColor)
    .fontSize(10)
    .font('Helvetica-Bold')
    .text('Date:', doc.page.width - 190, poInfoY + 45)
    .font('Helvetica')
    .text(new Date().toLocaleDateString('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric'
    }), doc.page.width - 190, poInfoY + 57);

  // ==================== VENDOR SECTION ====================
  const vendorY = 150;

  doc
    .fillColor(primaryColor)
    .fontSize(11)
    .font('Helvetica-Bold')
    .text('VENDOR / BILL TO', 50, vendorY);

  doc
    .rect(50, vendorY + 15, 220, 80)
    .fill(lightGray);

  doc
    .fillColor(textColor)
    .fontSize(11)
    .font('Helvetica-Bold')
    .text(approval.vendorName || approval.name || 'Vendor', 60, vendorY + 25);

  doc
    .fontSize(9)
    .font('Helvetica')
    .text(approval.vendorAddress || '', 60, vendorY + 42)
    .text(`Email: ${approval.emailTo || 'N/A'}`, 60, vendorY + 55);

  // ==================== ORDER DETAILS TABLE ====================
  const tableTop = 270;
  const colWidths = [30, 150, 50, 70, 70, 70];
  const colX = [50];
  for (let i = 1; i < colWidths.length; i++) {
    colX.push(colX[i - 1] + colWidths[i - 1]);
  }
  const tableWidth = colWidths.reduce((a, b) => a + b, 0);

  // Table header
  doc.rect(50, tableTop, tableWidth, 25).fill(primaryColor);

  const headers = ['#', 'DESCRIPTION', 'QTY', 'UNIT PRICE', 'TOTAL', 'SKU'];
  doc.fillColor('#ffffff').fontSize(9).font('Helvetica-Bold');

  headers.forEach((header, i) => {
    doc.text(header, colX[i] + 5, tableTop + 8, {
      width: colWidths[i] - 10,
      align: i === 0 ? 'center' : 'left'
    });
  });

  // Table row
  let y = tableTop + 25;
  const rowHeight = 28;

  const qty = approval.recommendedQty || 1;
  const unitPrice = approval.unitPrice || 0;
  const lineTotal = qty * unitPrice;

  doc.rect(50, y, tableWidth, rowHeight).fill(lightGray);
  doc.rect(50, y, tableWidth, rowHeight).stroke(borderColor);

  doc.fillColor(textColor).fontSize(9).font('Helvetica');

  doc.text('1', colX[0] + 5, y + 9, { width: colWidths[0] - 10, align: 'center' });
  doc.text(approval.name || 'Item', colX[1] + 5, y + 9, { width: colWidths[1] - 10 });
  doc.font('Helvetica-Bold').text(String(qty), colX[2] + 5, y + 9, { width: colWidths[2] - 10 });
  doc.font('Helvetica').text(`₹ ${unitPrice.toFixed(2)}`, colX[3] + 5, y + 9, { width: colWidths[3] - 10 });
  doc.font('Helvetica-Bold').text(`₹ ${lineTotal.toFixed(2)}`, colX[4] + 5, y + 9, { width: colWidths[4] - 10 });
  doc.font('Helvetica').fillColor('#718096').text(approval.sku || 'N/A', colX[5] + 5, y + 9, { width: colWidths[5] - 10 });

  // ==================== TOTALS SECTION ====================
  const totalsY = y + rowHeight + 15;
  const totalsX = doc.page.width - 200;

  doc
    .fillColor(textColor)
    .fontSize(10)
    .font('Helvetica')
    .text('Subtotal:', totalsX, totalsY)
    .text(`₹ ${lineTotal.toFixed(2)}`, totalsX + 80, totalsY);

  // Grand Total box
  const grandTotalY = totalsY + 25;
  doc.rect(totalsX - 10, grandTotalY - 5, 160, 25).fill(accentColor);

  doc
    .fillColor('#ffffff')
    .fontSize(11)
    .font('Helvetica-Bold')
    .text('GRAND TOTAL:', totalsX, grandTotalY + 2)
    .text(`₹ ${lineTotal.toFixed(2)}`, totalsX + 80, grandTotalY + 2);

  // ==================== TERMS & CONDITIONS ====================
  const termsY = grandTotalY + 50;

  doc
    .fillColor(primaryColor)
    .fontSize(10)
    .font('Helvetica-Bold')
    .text('TERMS & CONDITIONS', 50, termsY);

  doc
    .fillColor(textColor)
    .fontSize(8)
    .font('Helvetica')
    .text('1. Delivery should be made within the agreed timeline.', 50, termsY + 15)
    .text('2. All items must meet the specified quality standards.', 50, termsY + 27)
    .text('3. Payment will be processed as per agreed terms.', 50, termsY + 39);

  // ==================== FOOTER ====================
  const footerY = doc.page.height - 60;

  doc
    .moveTo(50, footerY)
    .lineTo(doc.page.width - 50, footerY)
    .strokeColor(borderColor)
    .stroke();

  doc
    .fillColor('#718096')
    .fontSize(8)
    .font('Helvetica')
    .text(
      'This is a system-generated Purchase Order. No signature required.',
      50,
      footerY + 10,
      { align: 'center', width: doc.page.width - 100 }
    );

  doc
    .text(
      `Generated on: ${new Date().toLocaleString('en-IN')}`,
      50,
      footerY + 22,
      { align: 'center', width: doc.page.width - 100 }
    );

  doc.end();
  return filePath;
}

app.post('/run-procurement', async (req, res) => {
  console.log('[REQUEST] /run-procurement received');
  const { spreadsheetUrl } = req.body;

  if (!spreadsheetUrl?.includes('docs.google.com/spreadsheets')) {
    console.log('[ERROR] Invalid spreadsheet URL');
    return res.status(400).json({ success: false, error: 'Invalid spreadsheet URL' });
  }

  let browser;
  try {
    browser = await playwright.chromium.launch({ headless: true });
    const page = await browser.newPage();

    console.log('[INFO] Attempting CSV export');
    let csvContent = null;
    const sheetIdMatch = spreadsheetUrl.match(/\/d\/([a-zA-Z0-9-_]+)/);
    if (sheetIdMatch) {
      const csvUrl = `https://docs.google.com/spreadsheets/d/${sheetIdMatch[1]}/export?format=csv`;
      console.log('[INFO] CSV export URL:', csvUrl);
      const r = await page.request.get(csvUrl);
      if (r.ok()) {
        csvContent = await r.text();
        console.log('[SUCCESS] CSV content fetched, length:', csvContent.length);
      } else {
        console.log('[ERROR] CSV export failed, status:', r.status());
      }
    }

    if (!csvContent) {
      console.log('[ERROR] No CSV content');
      throw new Error('Failed to export CSV. Sheet must be shared with "Anyone with the link" can view.');
    }

    console.log('[INFO] Parsing CSV');
    const { data: rows } = Papa.parse(csvContent, {
      header: true,
      skipEmptyLines: 'greedy'
    });

    if (rows.length === 0) {
      console.log('[ERROR] No rows found');
      return res.json({ success: false, message: 'No data rows found in CSV' });
    }

    const csvPreview = Papa.unparse(rows.slice(0, 20));
    console.log('[INFO] CSV preview prepared (20 rows)');

    console.log('[INFO] Calling extraction model');
    const extractionPrompt = `
You are an expert procurement data extraction assistant specialized in pharmacy / medical supply inventory sheets.

Your ONLY task is to convert the entire provided CSV content into a clean, structured JSON array of inventory items.

Rules you MUST strictly follow:
1. Output ONLY valid JSON — nothing else.
2. Return ONLY an array called "inventory" containing objects.
3. Each object MUST have exactly these fields (use exactly these field names):
   - sku: string
   - Product_Name: string
   - Product_URL: string
   - VendorEmail: string
   - Price: number
   - OnHand: number
   - AvgDailyDemand: number
   - MinStock: number
   - LeadTimeDays: number
   - ReorderQty: number
   - vendor: string
   - vendorOrderType: string

4. Use null for missing or unparseable values.
5. Convert all numeric fields to real numbers.
6. Trim all strings.

Input CSV:

${csvPreview}

Respond with only:
[
  {
    "sku": "...",
    "name": "...",
    ...
  },
  ...
]
`.trim();

    const extractionResult = await callGroq(
      [{ role: 'user', content: extractionPrompt }],
      MODEL_EXTRACTION
    );

    let inventory;
    try {
      const parsed = JSON.parse(extractionResult);
      inventory = parsed.inventory || parsed;
      console.log('[SUCCESS] Inventory extracted, items:', inventory.length);
    } catch (e) {
      console.error('[ERROR] Extraction parse failed:', e);
      throw new Error('Extraction model returned invalid JSON');
    }

    console.log('[INFO] Calling reasoning model');
    const reasoningPrompt = `
You are a strict JSON-only responder. You must NEVER output anything except valid JSON.

Given this inventory:

${JSON.stringify(inventory.slice(0, 30), null, 2)}

Analyze and recommend reorders. The formula you should use to recommend reorders is:

1) OnHand < MinStock or
2) OnHand < AvgDailyDemand * LeadTimeDays

The reorder quantity should be equal to the ReorderQty in the input if mentioned. If not mentioned, you can decide the reorder quantity based on necessity. 
only if one of these two conditions are satisfied, should you reorder.

Prioritize EMAIL_PO items as highest urgency.

Respond with **ONLY** this exact JSON structure — no text before, no text after, no code fences, no explanations:

{
  "summary": "short one-sentence overview",
  "totalItemsNeedingAttention": number,
  "estimatedTotalReorderValue": number or null,
  "recommendations": [
    {
      "sku": string,
      "name": string,
      "currentStock": number,
      "minStock": number,
      "recommendedQty": number,
      "unitPrice": number,
      "reason": "short one-sentence explanation",
      "urgency": "high" | "medium" | "low",
      "vendor": string,
      "orderType": string,
      "productLink": string,
      "vendorEmail": string
    }
  ],
  "risksAndNotes": ["short warning 1", "short warning 2"]
}

Do not include any other text. Do not wrap it in anything. Output raw JSON only.
`.trim();

    const reasoningResult = await callGroq(
      [{ role: 'user', content: reasoningPrompt }],
      MODEL_REASONING
    );

    let recommendations;
    try {
      recommendations = JSON.parse(reasoningResult);
      console.log('[SUCCESS] Recommendations generated, items:', recommendations.recommendations?.length || 0);

      // Apply reorder limit
      if (recommendations.recommendations && recommendations.recommendations.length > MAX_REORDER_ITEMS) {
        console.log(`[INFO] Limiting recommendations from ${recommendations.recommendations.length} to ${MAX_REORDER_ITEMS}`);
        recommendations.recommendations = recommendations.recommendations.slice(0, MAX_REORDER_ITEMS);
      }
    } catch (e) {
      console.error('[ERROR] Reasoning parse failed:', e, 'Raw response:', reasoningResult);
      throw new Error('Recommendation model returned invalid JSON');
    }

    res.json({
      success: true,
      inventory,
      rawInventory: rows,
      recommendations,
      totalItems: rows.length,
      maxReorderItems: MAX_REORDER_ITEMS
    });

  } catch (error) {
    console.error('[ERROR] /run-procurement failed:', error);
    res.status(500).json({ success: false, error: error.message });
  } finally {
    if (browser) await browser.close();
  }
});

app.post('/execute-reorders', async (req, res) => {
  console.log('[REQUEST] /execute-reorders received');
  const { recommendations } = req.body;

  if (!recommendations?.recommendations?.length) {
    console.log('[ERROR] No recommendations');
    return res.status(400).json({ success: false, error: 'No recommendations provided' });
  }

  console.log('[INFO] Found', recommendations.recommendations.length, 'recommendations');

  const emailPoItems = recommendations.recommendations.filter(r => r.orderType === 'EMAIL_PO' && r.vendorEmail);
  console.log('[INFO] EMAIL_PO items to process:', emailPoItems.length);

  const results = [];

  for (const item of emailPoItems) {
    console.log('[INFO] Drafting email for SKU:', item.sku);
    const emailPrompt = `
Draft a professional purchase order email for this item:

Item: ${item.name}
SKU: ${item.sku}
Quantity: ${item.recommendedQty}
Current stock: ${item.currentStock}
Min stock: ${item.minStock}
Reason: ${item.reason}
Urgency: ${item.urgency}

Vendor: ${item.vendor}
To: ${item.vendorEmail}

The email should be polite, clear, include the PO details, and request confirmation.

Return ONLY the full email body text (subject + body), no JSON, no extra text.
`.trim();

    const emailBody = await callGroq(
      [{ role: 'user', content: emailPrompt }],
      MODEL_EMAIL
    );

    results.push({
      sku: item.sku,
      name: item.name,
      orderType: 'EMAIL_PO',
      status: 'email_drafted',
      emailTo: item.vendorEmail,
      emailBody: emailBody,
      recommendedQty: item.recommendedQty,
      unitPrice: item.unitPrice || 0,
      vendorName: item.vendor || 'Vendor'
    });
  }

  console.log('[SUCCESS] EMAIL_PO drafts completed');

  res.json({
    success: true,
    message: 'EMAIL_PO drafts prepared',
    results
  });
});

app.post('/inventory-chat', async (req, res) => {
  const { question, inventory } = req.body;

  if (!question || !Array.isArray(inventory)) {
    return res.status(400).json({ success: false });
  }

  const systemPrompt = `
You are an inventory assistant.

You MUST obey all rules:
- You may ONLY answer questions using the provided inventory data.
- You MUST NOT use outside knowledge.
- If the answer cannot be derived strictly from inventory, respond with:
  "I can only answer questions related to the current inventory."

Inventory data:
${JSON.stringify(inventory, null, 2)}
`.trim();

  try {
    const answer = await callGroq(
      [
        { role: "system", content: systemPrompt },
        { role: "user", content: question }
      ],
      MODEL_REASONING
    );

    res.json({ success: true, answer });
  } catch (e) {
    res.status(500).json({ success: false });
  }
});

// ========== FETCH SHEET DATA (NO LLM) ==========
app.post('/fetch-sheet-data', async (req, res) => {
  console.log('[REQUEST] /fetch-sheet-data received');
  const { spreadsheetUrl } = req.body;

  if (!spreadsheetUrl?.includes('docs.google.com/spreadsheets')) {
    return res.status(400).json({ success: false, error: 'Invalid spreadsheet URL' });
  }

  let browser;
  try {
    browser = await playwright.chromium.launch({ headless: true });
    const page = await browser.newPage();

    const sheetIdMatch = spreadsheetUrl.match(/\/d\/([a-zA-Z0-9-_]+)/);
    if (!sheetIdMatch) {
      throw new Error('Could not extract sheet ID');
    }

    const csvUrl = `https://docs.google.com/spreadsheets/d/${sheetIdMatch[1]}/export?format=csv`;
    const r = await page.request.get(csvUrl);

    if (!r.ok()) {
      throw new Error('Failed to fetch sheet. Make sure it is shared publicly.');
    }

    const csvContent = await r.text();
    const { data: rows } = Papa.parse(csvContent, {
      header: true,
      skipEmptyLines: 'greedy'
    });

    console.log('[SUCCESS] Sheet data fetched, rows:', rows.length);
    res.json({ success: true, inventory: rows, totalItems: rows.length });

  } catch (error) {
    console.error('[ERROR] /fetch-sheet-data failed:', error);
    res.status(500).json({ success: false, error: error.message });
  } finally {
    if (browser) await browser.close();
  }
});

// ========== INVENTORY STATS ENDPOINT ==========
app.post('/inventory-stats', async (req, res) => {
  console.log('[REQUEST] /inventory-stats received');
  const { inventory } = req.body;

  if (!Array.isArray(inventory) || inventory.length === 0) {
    return res.status(400).json({ success: false, error: 'No inventory data provided' });
  }

  try {
    // Calculate statistics
    const stats = {
      totalSKUs: inventory.length,
      totalInventoryValue: 0,
      criticalItems: 0,
      lowStockItems: 0,
      avgLeadTime: 0,
      topDemand: [],
      topRevenue: [],
      daysUntilStockout: [],
      vendorDistribution: {},
      belowMinStock: [],
      overstocked: []
    };

    let totalLeadTime = 0;
    let leadTimeCount = 0;

    // Helper to get field value with flexible naming
    const getField = (item, ...possibleNames) => {
      for (const name of possibleNames) {
        // Try exact match first
        if (item[name] !== undefined) return item[name];
        // Try case-insensitive match
        const key = Object.keys(item).find(k => k.toLowerCase() === name.toLowerCase());
        if (key) return item[key];
      }
      return null;
    };

    inventory.forEach(item => {
      const price = parseFloat(getField(item, 'Price', 'price', 'Unit Price', 'UnitPrice', 'Cost')) || 0;
      const onHand = parseFloat(getField(item, 'OnHand', 'onHand', 'On Hand', 'Stock', 'Quantity', 'Qty')) || 0;
      const avgDailyDemand = parseFloat(getField(item, 'AvgDailyDemand', 'avgDailyDemand', 'Avg Daily Demand', 'Daily Demand', 'Demand')) || 0;
      const minStock = parseFloat(getField(item, 'MinStock', 'minStock', 'Min Stock', 'Minimum Stock', 'Reorder Point')) || 0;
      const leadTimeDays = parseFloat(getField(item, 'LeadTimeDays', 'leadTimeDays', 'Lead Time Days', 'Lead Time', 'LeadTime')) || 0;
      const vendor = getField(item, 'vendor', 'Vendor', 'Supplier') || 'Unknown';

      // Total inventory value
      stats.totalInventoryValue += price * onHand;


      // Lead time
      if (leadTimeDays > 0) {
        totalLeadTime += leadTimeDays;
        leadTimeCount++;
      }

      // Vendor distribution
      stats.vendorDistribution[vendor] = (stats.vendorDistribution[vendor] || 0) + 1;

      // Check stock levels
      if (onHand < minStock) {
        stats.lowStockItems++;
        stats.belowMinStock.push({
          sku: getField(item, 'sku', 'SKU', 'Item Code', 'Product Code'),
          name: getField(item, 'Product_Name', 'product_name', 'Name', 'Product Name', 'Item Name', 'Description'),
          onHand,
          minStock,
          deficit: minStock - onHand
        });
      }

      // Days until stockout
      const daysLeft = avgDailyDemand > 0 ? onHand / avgDailyDemand : 999;
      if (daysLeft < leadTimeDays) {
        stats.criticalItems++;
      }

      const sku = getField(item, 'sku', 'SKU', 'Item Code', 'Product Code');
      const name = getField(item, 'Product_Name', 'product_name', 'Name', 'Product Name', 'Item Name', 'Description');

      // Top demand items
      stats.topDemand.push({
        sku,
        name,
        avgDailyDemand
      });

      // Top revenue generators (price × demand)
      const dailyRevenue = price * avgDailyDemand;
      stats.topRevenue.push({
        sku,
        name,
        dailyRevenue,
        price,
        avgDailyDemand
      });

      // Days until stockout
      stats.daysUntilStockout.push({
        sku,
        name,
        daysLeft: Math.round(daysLeft * 10) / 10,
        onHand,
        avgDailyDemand
      });
    });

    // Sort and limit
    stats.topDemand = stats.topDemand
      .sort((a, b) => b.avgDailyDemand - a.avgDailyDemand)
      .slice(0, 5);

    stats.topRevenue = stats.topRevenue
      .sort((a, b) => b.dailyRevenue - a.dailyRevenue)
      .slice(0, 5);

    stats.daysUntilStockout = stats.daysUntilStockout
      .filter(i => i.daysLeft < 30 && i.avgDailyDemand > 0)
      .sort((a, b) => a.daysLeft - b.daysLeft)
      .slice(0, 5);

    stats.belowMinStock = stats.belowMinStock
      .sort((a, b) => b.deficit - a.deficit)
      .slice(0, 5);

    stats.avgLeadTime = leadTimeCount > 0 ? Math.round(totalLeadTime / leadTimeCount) : 0;
    stats.totalInventoryValue = Math.round(stats.totalInventoryValue * 100) / 100;

    console.log('[SUCCESS] Stats calculated');
    res.json({ success: true, stats });
  } catch (e) {
    console.error('[ERROR] /inventory-stats failed:', e);
    res.status(500).json({ success: false, error: e.message });
  }
});


app.post('/send-email-po', async (req, res) => {
  console.log('[REQUEST] /send-email-po received');
  const { approvals, companyInfo } = req.body;

  if (!Array.isArray(approvals) || approvals.length === 0) {
    console.log('[ERROR] No approvals provided');
    return res.status(400).json({ success: false, error: 'Missing or invalid approvals array' });
  }

  console.log('[INFO] Received approvals for', approvals.length, 'EMAIL_PO items');
  console.log('[INFO] Company info:', companyInfo?.name || 'Using defaults');

  for (const approval of approvals) {
    const { sku, name, emailTo, emailBody, recommendedQty, unitPrice, vendorName } = approval;
    if (!sku || !emailTo || !emailBody) {
      console.log('[WARN] Skipping invalid approval:', sku || 'unknown');
      continue;
    }

    const pdfPath = generatePurchaseOrderPDF({
      sku,
      name,
      emailTo,
      recommendedQty,
      unitPrice: unitPrice || 0,
      vendorName: vendorName || 'Vendor'
    }, companyInfo || {});

    await mailTransporter.sendMail({
      from: `"AutoSupply" <${process.env.MAIL_USER}>`,
      to: emailTo,
      subject: `Purchase Order - ${sku}`,
      text: emailBody,
      attachments: [
        {
          filename: path.basename(pdfPath),
          path: pdfPath
        }
      ]
    });

    console.log(`[EMAIL_PO] Sent PO for ${name} (${sku}) to ${emailTo}`);
  }

  res.json({
    success: true,
    message: 'Purchase Order emails sent successfully'
  });
});

// ========== AGENT ENDPOINTS ==========

// Generate search queries for an item
app.post('/agent-search', async (req, res) => {
  console.log('[REQUEST] /agent-search received');
  const { itemName, sku, quantity, category } = req.body;

  if (!itemName) {
    return res.status(400).json({ success: false, error: 'Missing itemName' });
  }

  const prompt = `
You are a shopping assistant. Generate 3 optimal search queries to find this product for purchase online.

Item: ${itemName}
SKU: ${sku || 'N/A'}
Quantity needed: ${quantity || 1}
Category hint: ${category || 'general'}

Rules:
1. Output ONLY valid JSON array of search query strings
2. First query should be most specific (include SKU if available)
3. Second query should be product name + "buy online"
4. Third query should be a broader search
5. Do NOT limit to specific stores - the search will find appropriate retailers

Example output:
["specific product name SKU123 buy", "product name buy online best price", "product category type purchase"]

Output ONLY the JSON array, nothing else:
`.trim();

  try {
    const result = await callGroq([{ role: 'user', content: prompt }], MODEL_EXTRACTION);
    const queries = JSON.parse(cleanJsonResponse(result));

    console.log('[SUCCESS] Generated search queries:', queries);
    res.json({ success: true, queries });
  } catch (e) {
    console.error('[ERROR] /agent-search failed:', e);
    res.status(500).json({ success: false, error: e.message });
  }
});

// Analyze search results and extract product options
app.post('/agent-analyze', async (req, res) => {
  console.log('[REQUEST] /agent-analyze received');
  const { searchResults, itemName, quantity } = req.body;

  if (!searchResults || !itemName) {
    return res.status(400).json({ success: false, error: 'Missing searchResults or itemName' });
  }

  const prompt = `
You are a shopping assistant analyzing search results to find the best product matches.

Looking for: ${itemName}
Quantity needed: ${quantity || 1}

Search results to analyze:
${JSON.stringify(searchResults.slice(0, 10), null, 2)}

Rules:
1. Output ONLY valid JSON
2. Select up to 5 best matching products that are likely buyable online
3. Prioritize well-known e-commerce sites (Amazon, Walmart, eBay, Target, Home Depot, Best Buy, Grainger, Uline, etc.)
4. Extract or estimate price if visible in snippet
5. Assign confidence score 0-100 based on how well it matches the search

Output format:
{
  "options": [
    {
      "title": "Product title",
      "site": "Retailer name",
      "url": "full URL",
      "price": "$XX.XX or null if unknown",
      "inStock": "yes" | "likely" | "unknown",
      "confidence": 85
    }
  ]
}

Output ONLY the JSON, nothing else:
`.trim();

  try {
    const result = await callGroq([{ role: 'user', content: prompt }], MODEL_REASONING);
    const analysis = JSON.parse(cleanJsonResponse(result));

    console.log('[SUCCESS] Analyzed options:', analysis.options?.length || 0);
    res.json({ success: true, ...analysis });
  } catch (e) {
    console.error('[ERROR] /agent-analyze failed:', e);
    res.status(500).json({ success: false, error: e.message });
  }
});

// Decide next action on a product page
app.post('/agent-decide', async (req, res) => {
  console.log('[REQUEST] /agent-decide received');
  const { pageContent, targetQty, currentUrl, itemName } = req.body;

  if (!pageContent) {
    return res.status(400).json({ success: false, error: 'Missing pageContent' });
  }

  const prompt = `
You are a web automation assistant. Analyze this page and decide the next action to add a product to cart.

Target item: ${itemName || 'as shown on page'}
Target quantity: ${targetQty || 1}
Current URL: ${currentUrl || 'unknown'}

Page content (truncated):
${pageContent.substring(0, 4000)}

Analyze and decide the NEXT action. Choose from:
- SET_QTY: Set quantity input (provide precise selector and value)
- CLICK_ADD: Click add to cart button (provide selector)
- GO_CART: Navigate to cart (provide selector or URL)
- EXTRACT_INFO: Extract product info (price, title, stock)
- FAIL: Cannot proceed (provide reason)

CRITICAL RULES for SET_QTY:
1. Identify ALL possible quantity controls: input fields, select dropdowns, stepper buttons
2. For input fields, provide the MOST SPECIFIC selector possible (prefer ID > name > class)
3. For select dropdowns, check if the target quantity is available as an option
4. For stepper buttons, note if there are plus/minus buttons
5. If multiple quantity controls exist, choose the most reliable one
6. Consider data attributes like [data-quantity], [data-qty]
7. Look for ARIA attributes like [role="spinbutton"]

Output format:
{
  "action": "SET_QTY" | "CLICK_ADD" | "GO_CART" | "EXTRACT_INFO" | "FAIL",
  "selector": "MOST SPECIFIC CSS selector or null",
  "value": "value to set or null",
  "reason": "brief explanation of why this selector was chosen",
  "extractedInfo": {
    "price": "$XX.XX or null",
    "title": "product title or null",
    "inStock": true/false/null
  }
}

Output ONLY the JSON, nothing else:
`.trim();

  try {
    const result = await callGroq([{ role: 'user', content: prompt }], MODEL_REASONING);
    const decision = JSON.parse(cleanJsonResponse(result));

    console.log('[SUCCESS] Agent decision:', decision.action, decision.reason);
    res.json({ success: true, ...decision });
  } catch (e) {
    console.error('[ERROR] /agent-decide failed:', e);
    res.status(500).json({ success: false, error: e.message });
  }
});

app.listen(3001, () => {
  console.log('AutoSupply backend running on http://localhost:3001');
});