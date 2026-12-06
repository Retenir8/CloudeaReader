import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import path from "node:path";

export async function checkAnnotatedExport({
  read,
  send,
  waitFor,
  click,
  ipc,
  card,
}) {
  const [{ id }] = await ipc("list_documents", {});
  const first = (await ipc("get_document_blocks", { id, page: 63 })).find((b) =>
    b.text.includes("Robustness"),
  );
  const later = (await ipc("get_document_blocks", { id, page: 64 })).find((b) =>
    b.text.includes("Measured curve"),
  );
  assert.ok(first && later);
  const blockSelection = (block) => ({
    quote: block.text,
    pageIndex: block.pageIndex,
    blockId: block.id,
    startOffset: 0,
    endOffset: Array.from(block.text).length,
    regions: block.lines.map((line) => line[1]),
  });
  const crossPage = await ipc("create_annotation", {
    document: id,
    color: "amber",
    note: "原文复核：中文备注。",
    spans: [
      { selection: blockSelection(first) },
      { selection: blockSelection(later) },
    ],
  });
  const skipped = await ipc("create_annotation", {
    document: id,
    color: "sage",
    note: "无字符锚点的旧批注",
    spans: [
      {
        selection: {
          quote: "A legacy opaque excerpt",
          pageIndex: 63,
          regions: [{ x: 0.65, y: 0.7, w: 0.06, h: 0.02 }],
        },
      },
    ],
  });
  const native = (file) =>
    execFileSync(
      "python",
      [
        "scripts/select-test-pdf.py",
        process.argv[3],
        file,
        "保存带标注的 PDF 副本",
      ],
      { timeout: 15000 },
    );
  const modal = "document.querySelector('.annotated-export')";
  await click("打开原文", card);
  await click("阅读设置");
  await click("导出带标注 PDF");
  await waitFor(() =>
    read(
      `${modal}?.querySelector('.export-summary')?.textContent.includes('2 条可导出注释')`,
    ),
  );
  assert.equal(
    await read(`${modal}.querySelector('button.primary').disabled`),
    true,
  );
  await read(`${modal}.querySelector('.export-confirmation input').click()`);
  await click("选择位置并导出", modal);
  native("--cancel");
  await waitFor(() =>
    read(
      `${modal}?.querySelector('[role=status]')?.textContent==='已取消选择保存位置'`,
    ),
  );
  const output = path.resolve(`.runtime/research-r4-ui-${randomUUID()}.pdf`);
  await click("选择位置并导出", modal);
  native(output);
  await waitFor(() =>
    read(
      `${modal}?.querySelector('.export-output')?.textContent.endsWith(${JSON.stringify(path.basename(output))})`,
    ),
  );
  assert.match(await read(`${modal}.textContent`), /原件哈希核对通过/);
  const check = execFileSync(
    "python",
    ["scripts/export-pdf-fixture.py", "--ui-copy", output],
    { timeout: 20000, encoding: "utf8" },
  );
  console.log(check.trim());
  if (process.env.CLOUDEA_UI_SCREENSHOTS === "1") {
    const { data } = await send("Page.captureScreenshot", { format: "png" });
    await writeFile(
      ".runtime/research-r4-export.png",
      Buffer.from(data, "base64"),
    );
  }
  await click("完成", modal);
  await ipc("delete_annotation", { document: id, id: crossPage.record.id });
  await ipc("delete_annotation", { document: id, id: skipped.record.id });
  await click("← 返回书架");
}
