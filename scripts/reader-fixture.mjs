export function readerFixture(key) {
  const pages = 128,
    data = "BT /F1 18 Tf 36 680 Td (Reading in context) Tj ET";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Count " +
      pages +
      " /Kids [" +
      Array.from({ length: pages }, (_, i) => 6 + i + " 0 R").join(" ") +
      "] >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Length " + data.length + " >>\nstream\n" + data + "\nendstream",
    "<< /Length 10485760 >>\nstream\n" + " ".repeat(10485760) + "\nendstream",
  ];
  for (let i = 0; i < pages; i++)
    objects.push(
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 540 720] /Resources << /Font << /F1 3 0 R >> >> /Contents 4 0 R >>",
    );
  let parts = ["%PDF-1.4\n% " + key + "\n"],
    length = parts[0].length;
  const offsets = ["0000000000 65535 f "];
  objects.forEach((o, i) => {
    offsets.push(String(length).padStart(10, "0") + " 00000 n ");
    const part = i + 1 + " 0 obj\n" + o + "\nendobj\n";
    parts.push(part);
    length += part.length;
  });
  parts.push(
    "xref\n0 " +
      offsets.length +
      "\n" +
      offsets.join("\n") +
      "\ntrailer\n<< /Size " +
      offsets.length +
      " /Root 1 0 R >>\nstartxref\n" +
      length +
      "\n%%EOF\n",
  );
  return parts.join("");
}
