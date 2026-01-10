import PDFDocument from "pdfkit";
import fs from "fs";
import path from "path";

export function generatePurchaseOrderPDF(po) {
  const doc = new PDFDocument({ margin: 50, size: "A4" });
  const filePath = path.join(
    process.cwd(),
    "tmp",
    `PO-${po.poNumber}.pdf`
  );

  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  doc.pipe(fs.createWriteStream(filePath));

  // Colors
  const primaryColor = "#1a365d";
  const accentColor = "#2b6cb0";
  const lightGray = "#f7fafc";
  const borderColor = "#e2e8f0";
  const textColor = "#2d3748";

  // ==================== HEADER ====================
  // Header background
  doc.rect(0, 0, doc.page.width, 120).fill(primaryColor);

  // Company name (from PO or default)
  const companyName = po.companyName || "AutoSupply Industries";
  doc
    .fillColor("#ffffff")
    .fontSize(16)
    .font("Helvetica-Bold")
    .text(companyName, 50, 40);

  // Company details
  const companyAddress = po.companyAddress || "Industrial Estate, Sector 5";
  const companyCity = po.companyCity || "Bengaluru, KA 560001";
  const companyPhone = po.companyPhone || "+91 98765 43210";

  doc
    .fontSize(8)
    .font("Helvetica")
    .text(companyAddress, 50, 60)
    .text(companyCity, 50, 71)
    .text(`Phone: ${companyPhone}`, 50, 82);

  // PURCHASE ORDER title on right
  doc
    .fontSize(28)
    .font("Helvetica-Bold")
    .text("PURCHASE ORDER", 300, 45, { align: "right", width: 200 });

  // ==================== PO INFO BOX ====================
  const poInfoY = 140;

  // PO Number and Date box
  doc
    .rect(doc.page.width - 200, poInfoY, 150, 60)
    .lineWidth(1)
    .stroke(borderColor);

  doc
    .fillColor(textColor)
    .fontSize(10)
    .font("Helvetica-Bold")
    .text("PO Number:", doc.page.width - 190, poInfoY + 10)
    .font("Helvetica")
    .fillColor(accentColor)
    .text(po.poNumber, doc.page.width - 190, poInfoY + 22);

  doc
    .fillColor(textColor)
    .font("Helvetica-Bold")
    .text("Date:", doc.page.width - 190, poInfoY + 38)
    .font("Helvetica")
    .text(new Date().toLocaleDateString("en-IN", {
      day: "2-digit",
      month: "short",
      year: "numeric"
    }), doc.page.width - 190, poInfoY + 50);

  // ==================== VENDOR SECTION ====================
  const vendorY = 150;

  // Vendor header
  doc
    .fillColor(primaryColor)
    .fontSize(11)
    .font("Helvetica-Bold")
    .text("VENDOR / BILL TO", 50, vendorY);

  // Vendor box
  doc
    .rect(50, vendorY + 15, 220, 80)
    .fill(lightGray);

  doc
    .fillColor(textColor)
    .fontSize(11)
    .font("Helvetica-Bold")
    .text(po.vendorName || "Vendor Name", 60, vendorY + 25);

  doc
    .fontSize(9)
    .font("Helvetica")
    .text(po.vendorAddress || "Vendor Address", 60, vendorY + 42)
    .text(po.vendorCity || "", 60, vendorY + 55)
    .text(`Phone: ${po.vendorPhone || "N/A"}`, 60, vendorY + 68)
    .text(`Email: ${po.vendorEmail || "N/A"}`, 60, vendorY + 81);

  // ==================== ORDER DETAILS TABLE ====================
  const tableTop = 270;
  const colWidths = [50, 180, 60, 80, 80, 80];
  const colX = [50];
  for (let i = 1; i < colWidths.length; i++) {
    colX.push(colX[i - 1] + colWidths[i - 1]);
  }
  const tableWidth = colWidths.reduce((a, b) => a + b, 0);

  // Table header
  doc.rect(50, tableTop, tableWidth, 25).fill(primaryColor);

  const headers = ["#", "DESCRIPTION", "QTY", "UNIT PRICE", "TOTAL", "SKU"];
  doc.fillColor("#ffffff").fontSize(9).font("Helvetica-Bold");

  headers.forEach((header, i) => {
    doc.text(header, colX[i] + 5, tableTop + 8, {
      width: colWidths[i] - 10,
      align: i === 0 ? "center" : "left"
    });
  });

  // Table rows
  let y = tableTop + 25;
  let grandTotal = 0;
  const rowHeight = 28;

  po.items.forEach((item, index) => {
    const lineTotal = item.qty * item.unitPrice;
    grandTotal += lineTotal;

    // Alternate row background
    if (index % 2 === 0) {
      doc.rect(50, y, tableWidth, rowHeight).fill(lightGray);
    } else {
      doc.rect(50, y, tableWidth, rowHeight).fill("#ffffff");
    }

    // Row border
    doc.rect(50, y, tableWidth, rowHeight).stroke(borderColor);

    doc.fillColor(textColor).fontSize(9).font("Helvetica");

    // Item number
    doc.text((index + 1).toString(), colX[0] + 5, y + 9, {
      width: colWidths[0] - 10,
      align: "center"
    });

    // Description
    doc.text(item.name || item.desc || "Item", colX[1] + 5, y + 9, {
      width: colWidths[1] - 10
    });

    // Quantity
    doc.text(item.qty.toString(), colX[2] + 5, y + 9, {
      width: colWidths[2] - 10
    });

    // Unit price
    doc.text(`₹ ${item.unitPrice.toFixed(2)}`, colX[3] + 5, y + 9, {
      width: colWidths[3] - 10
    });

    // Total
    doc.font("Helvetica-Bold").text(`₹ ${lineTotal.toFixed(2)}`, colX[4] + 5, y + 9, {
      width: colWidths[4] - 10
    });

    // SKU
    doc.font("Helvetica").fillColor("#718096")
      .text(item.sku || "N/A", colX[5] + 5, y + 9, {
        width: colWidths[5] - 10
      });

    y += rowHeight;
  });

  // ==================== TOTALS SECTION ====================
  const totalsY = y + 20;
  const totalsX = doc.page.width - 200;

  // Subtotal
  doc
    .fillColor(textColor)
    .fontSize(10)
    .font("Helvetica")
    .text("Subtotal:", totalsX, totalsY)
    .text(`₹ ${grandTotal.toFixed(2)}`, totalsX + 80, totalsY);

  // Tax (if applicable)
  const taxRate = po.taxRate || 0;
  const taxAmount = grandTotal * (taxRate / 100);

  if (taxRate > 0) {
    doc
      .text(`Tax (${taxRate}%):`, totalsX, totalsY + 18)
      .text(`₹ ${taxAmount.toFixed(2)}`, totalsX + 80, totalsY + 18);
  }

  // Grand Total box
  const grandTotalY = taxRate > 0 ? totalsY + 40 : totalsY + 25;
  doc.rect(totalsX - 10, grandTotalY - 5, 160, 25).fill(accentColor);

  doc
    .fillColor("#ffffff")
    .fontSize(11)
    .font("Helvetica-Bold")
    .text("GRAND TOTAL:", totalsX, grandTotalY + 2)
    .text(`${po.currency || "₹"} ${(grandTotal + taxAmount).toFixed(2)}`, totalsX + 80, grandTotalY + 2);

  // ==================== TERMS & CONDITIONS ====================
  const termsY = grandTotalY + 60;

  doc
    .fillColor(primaryColor)
    .fontSize(10)
    .font("Helvetica-Bold")
    .text("TERMS & CONDITIONS", 50, termsY);

  doc
    .fillColor(textColor)
    .fontSize(8)
    .font("Helvetica")
    .text("1. Delivery should be made within the agreed timeline.", 50, termsY + 15)
    .text("2. All items must meet the specified quality standards.", 50, termsY + 27)
    .text("3. Payment will be processed as per agreed terms.", 50, termsY + 39)
    .text("4. Any discrepancies must be reported within 48 hours of delivery.", 50, termsY + 51);

  // ==================== NOTES ====================
  if (po.notes) {
    const notesY = termsY + 75;
    doc
      .fillColor(primaryColor)
      .fontSize(10)
      .font("Helvetica-Bold")
      .text("NOTES", 50, notesY);

    doc
      .fillColor(textColor)
      .fontSize(9)
      .font("Helvetica")
      .text(po.notes, 50, notesY + 15, { width: 400 });
  }

  // ==================== FOOTER ====================
  const footerY = doc.page.height - 60;

  // Footer line
  doc
    .moveTo(50, footerY)
    .lineTo(doc.page.width - 50, footerY)
    .strokeColor(borderColor)
    .stroke();

  doc
    .fillColor("#718096")
    .fontSize(8)
    .font("Helvetica")
    .text(
      "This is a system-generated Purchase Order. No signature required.",
      50,
      footerY + 10,
      { align: "center", width: doc.page.width - 100 }
    );

  doc
    .text(
      `Generated on: ${new Date().toLocaleString("en-IN")}`,
      50,
      footerY + 22,
      { align: "center", width: doc.page.width - 100 }
    );

  doc.end();

  return filePath;
}
