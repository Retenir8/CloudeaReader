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
          : withFigure && i >= 64 && i <= 66
            ? `[4 0 R ${i + 71} 0 R]`
            : "4 0 R") +
        " >>",
    );
  const annotations = [
    ...(withFigure
      ? ["BT /F1 14 Tf 36 654 Td (1. Research methods) Tj ET"]
      : []),
    "BT /F1 15 Tf 36 620 Td (Robustness is shown in Table I.) Tj ET",
    "BT /F1 15 Tf 36 545 Td (Table I. Validation results) Tj ET",
    "36 530 m 265 530 l S",
    "BT /F1 12 Tf 36 510 Td (Method) Tj 120 0 Td (Accuracy) Tj ET",
    "BT /F1 12 Tf 36 480 Td (Baseline) Tj 120 0 Td (95 percent) Tj ET",
    "36 460 m 265 460 l S",
    ...(withFigure
      ? [
          "BT /F1 14 Tf 36 403 Td (The curve appears in Figure 2.) Tj ET",
          "BT /F1 14 Tf 36 368 Td (Results appear in Table II and Table III.) Tj ET",
        ]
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
    const ruledTable = [
      "BT /F1 14 Tf 36 616 Td (Table II: Repeated measurements) Tj ET",
      "q 0.91 0.95 1 rg 36 513 324 84 re f 36 484 324 23 re f Q",
      ...[597, 563, 538, 513, 484].map((y) => `36 ${y} m 360 ${y} l S`),
      "BT /F1 12 Tf 42 578 Td (Method) Tj 115 0 Td (Score) Tj 130 0 Td (Samples) Tj ET",
      "BT /F1 12 Tf 42 553 Td (Alpha) Tj 115 0 Td (9.1) Tj 130 0 Td (30) Tj ET",
      "BT /F1 12 Tf 42 528 Td (Beta) Tj 115 0 Td (8.5) Tj 130 0 Td (28) Tj ET",
      "BT /F1 12 Tf 42 503 Td (Gamma) Tj 115 0 Td (9.4) Tj 130 0 Td (31) Tj ET",
      "BT /F1 14 Tf 36 448 Td (Table IV: Another table) Tj ET",
      "36 429 m 360 429 l S",
    ].join("\n");
    const borderlessTable = [
      "BT /F1 12 Tf 36 588 Td (Group) Tj 80 0 Td (Count) Tj 90 0 Td (Rate) Tj ET",
      "BT /F1 12 Tf 36 563 Td (North) Tj 80 0 Td (125) Tj 90 0 Td (0.82) Tj ET",
      "BT /F1 12 Tf 36 539 Td (South) Tj 80 0 Td (146) Tj 90 0 Td (0.73) Tj ET",
      "BT /F1 12 Tf 36 515 Td (West) Tj 80 0 Td (139) Tj 90 0 Td (0.91) Tj ET",
      "BT /F1 12 Tf 310 563 Td (The neighbouring column holds prose.) Tj ET",
      "BT /F1 12 Tf 310 539 Td (It remains outside this table crop.) Tj ET",
      "BT /F1 14 Tf 36 488 Td (Table III Borderless comparison) Tj ET",
      "BT /F1 12 Tf 36 443 Td (This paragraph starts after the table caption.) Tj ET",
    ].join("\n");
    for (const stream of [figure, ruledTable, borderlessTable]) {
      objects.push(
        `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
      );
    }
    const outline = objects.length + 1;
    objects[0] = `<< /Type /Catalog /Pages 2 0 R /Outlines ${outline} 0 R >>`;
    objects.push(
      `<< /Type /Outlines /First ${outline + 1} 0 R /Last ${outline + 2} 0 R /Count 3 >>`,
      `<< /Title (Starting point) /Parent ${outline} 0 R /Dest [6 0 R /Fit] /Next ${outline + 2} 0 R >>`,
      `<< /Title (Research methods) /Parent ${outline} 0 R /Prev ${outline + 1} 0 R /Dest [69 0 R /XYZ 36 679 null] /First ${outline + 3} 0 R /Last ${outline + 3} 0 R /Count 1 >>`,
      `<< /Title (Measured curve) /Parent ${outline + 2} 0 R /Dest [70 0 R /XYZ 36 615 null] >>`,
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
