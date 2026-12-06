// A printable PDF with known evidence for desktop research-flow tests.
export function researchPaperFixture() {
  const text = (value, x, y, size = 14) =>
    `BT /F1 ${size} Tf ${x} ${y} Td (${value.replace(/[()\\]/g, "\\$&")}) Tj ET`;
  const sections = [
    [
      text("A Calibration Pipeline for Text Labels", 48, 700, 21),
      text("Abstract", 48, 653, 18),
      text("We address unreliable scores on new text collections.", 48, 623),
      text("The key challenge is changing document vocabulary.", 48, 598),
      text(
        "A lightweight calibrator adjusts predictions without retraining the encoder.",
        48,
        572,
      ),
      text("1. Method", 48, 516, 18),
      text(
        "The encoder receives tokens and produces one feature vector.",
        48,
        486,
      ),
      text(
        "The calibrator takes that vector and returns the final score.",
        48,
        461,
      ),
      text(
        "The score follows y = W*x + b. W is the weight and b is the bias.",
        48,
        435,
      ),
      text(
        "Although the encoder is frozen, the calibrator adjusts the score.",
        48,
        408,
      ),
    ],
    [
      text("2. Architecture", 48, 700, 18),
      "q 0.92 0.94 0.97 rg 45 545 445 100 re f",
      "0.20 0.32 0.55 RG 2 w 65 577 116 45 re S 282 577 146 45 re S",
      "180 599 m 280 599 l S 267 608 m 280 599 l 267 589 l S Q",
      text("Encoder", 86, 596),
      text("Calibrator", 306, 596),
      text("Figure 1. Encoder passes features to the calibrator.", 48, 516),
      text(
        "During training, labels update only the calibrator weights.",
        48,
        459,
      ),
      text(
        "During inference, tokens pass through both components to the score.",
        48,
        433,
      ),
      text("The encoder stays frozen in both stages.", 48, 407),
    ],
    [
      text("3. Datasets and evaluation", 48, 700, 18),
      text("The North collection contains 125 labeled documents.", 48, 664),
      text("We split North into 100 training and 25 test documents.", 48, 638),
      text("We lowercase tokens before computing feature vectors.", 48, 612),
      text("Accuracy is reported on the test split.", 48, 586),
      text("The authors report 92 percent accuracy on North.", 48, 560),
      text("4. Limitations", 48, 490, 18),
      text(
        "Only one collection was evaluated. Results may not generalize.",
        48,
        457,
      ),
      text("No estimate was provided for a multilingual collection.", 48, 431),
    ],
  ];
  const records = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [5 0 R 7 0 R 9 0 R] /Count 3 >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Title (A Calibration Pipeline for Text Labels) /Author (Desktop QA) >>",
  ];
  for (const lines of sections) {
    const content = lines.join("\n");
    records.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 560 760] /Resources << /Font << /F1 3 0 R >> >> /Contents ${records.length + 2} 0 R >>`,
      `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    );
  }
  let pdf = "%PDF-1.4\n";
  const offsets = ["0000000000 65535 f "];
  for (const [index, record] of records.entries()) {
    offsets.push(`${String(pdf.length).padStart(10, "0")} 00000 n `);
    pdf += `${index + 1} 0 obj\n${record}\nendobj\n`;
  }
  const xref = pdf.length;
  return Buffer.from(
    `${pdf}xref\n0 ${offsets.length}\n${offsets.join("\n")}\ntrailer\n<< /Size ${offsets.length} /Root 1 0 R /Info 4 0 R >>\nstartxref\n${xref}\n%%EOF\n`,
    "ascii",
  );
}
