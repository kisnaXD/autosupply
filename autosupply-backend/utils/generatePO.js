import PDFDocument from "pdfkit";
import fs from "fs";
import path from "path";

export function generatePurchaseOrderPDF(po) {
  const doc = new PDFDocument({ margin: 50 });
  const filePath = path.join(
    process.cwd(),
    "tmp",
    `PO-${po.poNumber}.pdf`
  );

  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  doc.pipe(fs.createWriteStream(filePath));

  doc
    .fontSize(20)
    .text("PURCHASE ORDER", { align: "right" });

  doc.moveDown();

  doc
    .fontSize(10)
    .text(`PO Number: ${po.poNumber}`)
    .text(`Date: ${new Date().toLocaleDateString()}`)
    .moveDown();

  doc.fontSize(12).text("Vendor");
  doc.fontSize(10)
    .text(po.vendorName)
    .text(po.vendorEmail);

  doc.moveDown(2);

  doc.fontSize(12).text("Order Details");
  doc.moveDown(0.5);

  const tableTop = doc.y;
  const colX = [50, 200, 320, 400, 480];

  doc.fontSize(10);
  doc.text("SKU", colX[0], tableTop);
  doc.text("Item", colX[1], tableTop);
  doc.text("Qty", colX[2], tableTop);
  doc.text("Unit", colX[3], tableTop);
  doc.text("Total", colX[4], tableTop);

  let y = tableTop + 20;
  let grandTotal = 0;

  po.items.forEach(item => {
    const lineTotal = item.qty * item.unitPrice;
    grandTotal += lineTotal;

    doc.text(item.sku, colX[0], y);
    doc.text(item.name, colX[1], y, { width: 110 });
    doc.text(item.qty, colX[2], y);
    doc.text(item.unitPrice.toFixed(2), colX[3], y);
    doc.text(lineTotal.toFixed(2), colX[4], y);
    y += 20;
  });

  doc.moveDown(2);
  doc.text(`Grand Total: ${po.currency} ${grandTotal.toFixed(2)}`, {
    align: "right"
  });

  doc.moveDown(3);
  doc.fontSize(9).text(
    "This is a system generated Purchase Order. No signature required.",
    { align: "center" }
  );

  doc.end();

  return filePath;
}
