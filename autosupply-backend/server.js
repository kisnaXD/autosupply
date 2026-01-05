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
app.use(express.json());

const GROQ_API_KEY = process.env.GROQ_API_KEY;
const MODEL_EXTRACTION = 'llama-3.1-8b-instant';
const MODEL_REASONING = 'llama-3.3-70b-versatile';
const MODEL_EMAIL = 'llama-3.1-8b-instant';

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

function generatePurchaseOrderPDF(approval) {
  const dir = path.join(__dirname, 'tmp');
  fs.mkdirSync(dir, { recursive: true });

  const filePath = path.join(dir, `PO-${approval.sku}.pdf`);
  const doc = new PDFDocument({ margin: 50 });
  doc.pipe(fs.createWriteStream(filePath));

  doc.fontSize(20).text('PURCHASE ORDER', { align: 'right' });
  doc.moveDown();

  doc.fontSize(10);
  doc.text(`SKU: ${approval.sku}`);
  doc.text(`Item: ${approval.name}`);
  doc.text(`Quantity: ${approval.recommendedQty || 'N/A'}`);
  doc.text(`Vendor Email: ${approval.emailTo}`);
  doc.text(`Date: ${new Date().toLocaleDateString()}`);

  doc.moveDown(2);
  doc.fontSize(9).text(
    'This is a system generated Purchase Order from AutoSupply.',
    { align: 'center' }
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

    const csvPreview = Papa.unparse(rows.slice(0, 12));
    console.log('[INFO] CSV preview prepared');

    console.log('[INFO] Calling extraction model');
    const extractionPrompt = `
You are an expert procurement data extraction assistant specialized in pharmacy / medical supply inventory sheets.

Your ONLY task is to convert the entire provided CSV content into a clean, structured JSON array of inventory items.

Rules you MUST strictly follow:
1. Output ONLY valid JSON — nothing else.
2. Return ONLY an array called "inventory" containing objects.
3. Each object MUST have exactly these fields (use exactly these field names):
   - sku: string
   - name: string
   - description: string
   - onHand: number
   - minStock: number
   - avgDailyDemand: number
   - leadTimeDays: number
   - reorderQty: number
   - vendor: string
   - vendorOrderType: string
   - productLink: string
   - vendorEmail: string
   - moq: number
   - autoApprove: boolean
   - priorityNotes: string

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

Analyze and recommend reorders.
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
    } catch (e) {
      console.error('[ERROR] Reasoning parse failed:', e, 'Raw response:', reasoningResult);
      throw new Error('Recommendation model returned invalid JSON');
    }

    res.json({
      success: true,
      inventory,
      recommendations,
      totalItems: inventory.length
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
      recommendedQty: item.recommendedQty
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


app.post('/send-email-po', async (req, res) => {
  console.log('[REQUEST] /send-email-po received');
  const { approvals } = req.body;

  if (!Array.isArray(approvals) || approvals.length === 0) {
    console.log('[ERROR] No approvals provided');
    return res.status(400).json({ success: false, error: 'Missing or invalid approvals array' });
  }

  console.log('[INFO] Received approvals for', approvals.length, 'EMAIL_PO items');

  for (const approval of approvals) {
    const { sku, name, emailTo, emailBody, recommendedQty } = approval;
    if (!sku || !emailTo || !emailBody) {
      console.log('[WARN] Skipping invalid approval:', sku || 'unknown');
      continue;
    }

    const pdfPath = generatePurchaseOrderPDF({
      sku,
      name,
      emailTo,
      recommendedQty
    });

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