import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

export async function checkResearchOcr({ read, send, waitFor, click, ipc }) {
  const file = process.env.CLOUDEA_SMOKE_OCR_PDF;
  if (!file) return;
  const preexisting = await ipc("list_documents", {});
  const original = createHash("sha256")
    .update(await readFile(file))
    .digest("hex");
  if (await read("!!document.querySelector('.reading')"))
    await click("← 返回书架");
  await ipc("set_network_mode", { mode: "offline" });
  await click("＋ 导入文献");
  await click("选择本地 PDF");
  execFileSync(
    "python",
    ["scripts/select-test-pdf.py", process.argv[3], resolve(file)],
    { timeout: 15000 },
  );
  const card =
    "[...document.querySelectorAll('article')].find(item=>item.querySelector('h2')?.textContent==='Offline OCR verification')";
  await waitFor(() => read(`!!${card}`));
  const doc = (await ipc("list_documents", {})).find(
    ({ id }) => !preexisting.some((item) => item.id === id),
  );
  assert.ok(doc?.id);
  const layer = (page) => ipc("get_ocr_layer", { id: doc.id, page });
  const search = (query) =>
    ipc("search_library", {
      requestId: randomUUID(),
      query: {
        folderId: "all",
        tagIds: [],
        sort: "recent",
        offset: 0,
        field: "body",
        query,
      },
    });
  const setValue = (selector, value, select = false) =>
    read(`(() => {
      const input = document.querySelector(${JSON.stringify(selector)});
      Object.getOwnPropertyDescriptor(${select ? "HTMLSelectElement" : "HTMLInputElement"}.prototype, "value").set.call(input,${JSON.stringify(value)});
      input.dispatchEvent(new Event(${JSON.stringify(select ? "change" : "input")}, {bubbles:true}));
    })()`);
  const jump = async (page) => {
    await read(
      `document.querySelector('.pdfViewer .page[data-page-number="${page}"]').scrollIntoView()`,
    );
    await waitFor(() =>
      read(
        `document.querySelector('.reader-position')?.textContent === "${page} / 4"`,
      ),
    );
  };
  const open = async () => {
    await click("阅读设置");
    await click("识别扫描页", "document.querySelector('.reader-menu')");
  };
  const close = () =>
    read("document.querySelector('.ocr-panel header button').click()");
  const range = (value) =>
    setValue('.ocr-panel input[aria-label="OCR 页码"]', value);
  const selectEnglish = (bilingual) =>
    setValue(
      '.ocr-panel select[aria-label="OCR 语言"]',
      bilingual ? "chineseEnglish" : "english",
      true,
    );
  await click("打开原文", card);
  await waitFor(() => read("!!document.querySelector('.pdfViewer canvas')"));
  await open();
  if (process.env.CLOUDEA_SMOKE_OCR_MISSING === "1") {
    await waitFor(() =>
      read(
        "document.querySelector('.ocr-panel')?.textContent.includes('缺少本地引擎')",
      ),
    );
    assert.equal(
      await read("document.querySelector('.ocr-panel .primary').disabled"),
      true,
    );
    assert.equal(await layer(0), null);
    console.log(
      "Missing OCR engine shows disabled offline recognition while the PDF remains readable",
    );
    return;
  }
  assert.equal((await search("Offline evidence")).total, 0);
  await range("1");
  await click("开始离线识别");
  await waitFor(() =>
    read(
      "document.querySelector('.ocr-panel [role=status]')?.textContent.includes('已识别 1 页')",
    ),
  );
  const english = await layer(0);
  assert.ok(english.confidence > 0.8);
  assert.ok(
    english.lines[0].words
      .map((word) => word.text)
      .join(" ")
      .startsWith("Offline evidence"),
  );
  assert.ok(english.lines[0].rect.x > 0.04 && english.lines[0].rect.x < 0.1);
  const indexed = await search("Offline evidence");
  assert.equal(indexed.hits[doc.id][0].anchor.revision, "ocr-1");
  await range("2-4");
  await selectEnglish(true);
  await click("开始离线识别");
  await waitFor(() =>
    read(
      "document.querySelector('.ocr-panel [role=status]')?.textContent.includes('已识别 2 页，跳过 1 页')",
    ),
  );
  const chinese = await layer(2);
  assert.equal(await layer(1), null);
  assert.ok(chinese.confidence > 0.7);
  assert.ok(
    chinese.lines
      .flatMap(({ words }) => words)
      .map(({ text }) => text)
      .join("")
      .includes("训练和评估"),
  );
  assert.ok(
    [90, 270].includes(chinese.rotation),
    "detect image direction before recognition",
  );
  const skewed = await layer(3);
  assert.ok(
    skewed.lines
      .flatMap(({ words }) => words)
      .map(({ text }) => text)
      .join(" ")
      .includes("Offline evidence"),
  );
  assert.equal((await search("训练和评估")).hits[doc.id][0].pageIndex, 2);
  await close();
  await jump(1);
  await waitFor(() =>
    read(
      "document.querySelector('.page[data-page-number=\"1\"] .ocr-text-layer')?.textContent.includes('Offline evidence')",
    ),
  );
  const geometry = await read(`(() => {
    const page = document.querySelector('.page[data-page-number="1"]');
    const a = page.getBoundingClientRect();
    const b = page.querySelector('.ocr-text-layer span').getBoundingClientRect();
    return [(b.x-a.x)/a.width, b.width/a.width];
  })()`);
  assert.ok(Math.abs(geometry[0] - english.lines[0].words[0].rect.x) < 0.006);
  assert.ok(Math.abs(geometry[1] - english.lines[0].words[0].rect.w) < 0.006);
  await read(`(() => {
    const [first, second] = document.querySelectorAll('.page[data-page-number="1"] .ocr-text-layer span');
    const range = document.createRange();
    range.setStart(first.firstChild,0);
    range.setEnd(second.firstChild,second.textContent.length);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
    first.dispatchEvent(new PointerEvent('pointerup',{bubbles:true}));
  })()`);
  await click("高光", "document.querySelector('.selection-tools')");
  await read(
    "document.querySelector('.selection-tools button[data-color=amber]').click()",
  );
  const [mark] = await waitFor(async () => {
    const marks = await ipc("list_annotations", { document: doc.id });
    return marks.length ? marks : null;
  });
  assert.equal(mark.spans[0].anchor.quote, "Offline evidence");
  assert.equal(mark.spans[0].anchor.revision, "ocr-1");
  await click("查找");
  await setValue('input[aria-label="查找正文"]', "训练和评估");
  await waitFor(() =>
    read("document.querySelector('.reader-position')?.textContent==='3 / 4'"),
  );
  await waitFor(() =>
    read(
      "!!document.querySelector('.page[data-page-number=\"3\"] .source-highlight')",
    ),
  );
  await read(
    "document.querySelector('.document-find button[aria-label=\"关闭查找\"]').click()",
  );
  await jump(1);
  await click("重排");
  await waitFor(() =>
    read(
      "document.querySelector('.reflow article')?.textContent.includes('Offline evidence')",
    ),
  );
  if (process.env.CLOUDEA_UI_SCREENSHOTS === "1") {
    const { data } = await send("Page.captureScreenshot", { format: "png" });
    await writeFile(
      ".runtime/research-r6-reflow.png",
      Buffer.from(data, "base64"),
    );
  }
  await click("查看原版");
  await jump(1);
  await open();
  await click("移除本页识别");
  await click("确认移除");
  await waitFor(() =>
    read(
      "document.querySelector('.ocr-panel [role=status]')?.textContent.includes('已移除第 1 页')",
    ),
  );
  assert.equal(await layer(0), null);
  const { hits: remaining } = await ipc("search_document", {
    requestId: randomUUID(),
    id: doc.id,
    query: "evidence",
    options: { caseSensitive: false, entireWord: false },
  });
  assert.ok(remaining.some(({ pageIndex }) => pageIndex === 3));
  assert.ok(remaining.every(({ pageIndex }) => pageIndex !== 0));
  const retained = await ipc("resolve_anchor", {
    anchor: mark.spans[0].anchor,
  });
  assert.equal(retained.revision, "pdf-region-1");
  assert.equal(retained.pageIndex, 0);
  await range("1");
  await click("开始离线识别");
  await click("停止识别");
  await waitFor(() =>
    read(
      "document.querySelector('.ocr-panel [role=status]')?.textContent.includes('已停止')",
    ),
  );
  assert.equal(await layer(0), null);
  const chunks = [];
  for (let offset = 0; offset < doc.bytes; offset += 1024 * 1024) {
    const count = Math.min(doc.bytes - offset, 1024 * 1024);
    const result = await send("Runtime.evaluate", {
      expression: `(async()=>Array.from(new Uint8Array(await window.__TAURI_INTERNALS__.invoke("read_pdf_range",
      {id:${JSON.stringify(doc.id)},start:${offset},count:${count}}))))()`,
      awaitPromise: true,
      returnByValue: true,
    });
    if (result.exceptionDetails) throw Error(result.exceptionDetails.text);
    chunks.push(Buffer.from(result.result.value));
  }
  assert.equal(
    createHash("sha256").update(Buffer.concat(chunks)).digest("hex"),
    original,
  );
  console.log(
    "Real offline Tesseract: English, bilingual rotated and skewed raster pages, skip native text, aligned selection, SQLCipher search, reversible OCR with retained anchors, cancel and source hash",
  );
}
