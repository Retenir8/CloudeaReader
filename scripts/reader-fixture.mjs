export function readerFixture(key, withFigure = false) {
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
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 540 720] /Resources << /Font << /F1 3 0 R >> >> /Contents " +
        (i === 63
          ? "[4 0 R 134 0 R]"
          : withFigure && i === 64
            ? "[4 0 R 135 0 R]"
            : "4 0 R") +
        " >>",
    );
  const annotations = [
    "BT /F1 15 Tf 36 620 Td (Robustness is shown in Table I.) Tj ET",
    "BT /F1 15 Tf 36 545 Td (Table I. Validation results) Tj ET",
    "36 530 m 265 530 l S",
    "BT /F1 12 Tf 36 510 Td (Method) Tj 120 0 Td (Accuracy) Tj ET",
    "BT /F1 12 Tf 36 480 Td (Baseline) Tj 120 0 Td (95 percent) Tj ET",
    "36 460 m 265 460 l S",
    ...(withFigure
      ? ["BT /F1 14 Tf 36 403 Td (The curve appears in Figure 2.) Tj ET"]
      : []),
  ].join("\n");
  objects.push(
    "<< /Length " +
      annotations.length +
      " >>\nstream\n" +
      annotations +
      "\nendstream",
  );
  if (withFigure) {
    const figure = [
      "q 0.87 0.92 0.96 rg 36 525 220 100 re f",
      "0.1 0.3 0.5 RG 2 w 36 525 m 68 570 l 116 552 l 184 610 l 256 625 l S Q",
      "BT /F1 14 Tf 36 501 Td (Figure 2. Measured curve.) Tj ET",
    ].join("\n");
    objects.push(
      `<< /Length ${figure.length} >>\nstream\n${figure}\nendstream`,
    );
  }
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
