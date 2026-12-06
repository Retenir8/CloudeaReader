import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";

export async function checkResearchSearch({
  read,
  send,
  waitFor,
  click,
  ipc,
  card,
}) {
  const field = 'select[aria-label="搜索范围"]';
  const libraryInput = 'input[aria-label="搜索文献"]';
  const findInput = 'input[aria-label="查找正文"]';
  const setValue = (selector, value, select = false) =>
    read(`(() => {
    const element = document.querySelector(${JSON.stringify(selector)});
    Object.getOwnPropertyDescriptor(${select ? "HTMLSelectElement" : "HTMLInputElement"}.prototype, 'value').set.call(element, ${JSON.stringify(value)});
    element.dispatchEvent(new Event(${select ? "'change'" : "'input'"}, { bubbles: true }));
  })()`);
  const key = async (name, modifiers = 0) => {
    await send("Input.dispatchKeyEvent", {
      type: "keyDown",
      key: name,
      code: name.length === 1 ? `Key${name.toUpperCase()}` : name,
      modifiers,
    });
    await send("Input.dispatchKeyEvent", {
      type: "keyUp",
      key: name,
      modifiers,
    });
  };
  const first = (await ipc("list_documents", {}))[0];
  const search = (query, field, overrides = {}) =>
    ipc("search_library", {
      requestId: randomUUID(),
      query: {
        folderId: "all",
        tagIds: [],
        sort: "recent",
        offset: 0,
        query,
        field,
        ...overrides,
      },
    });
  const before = await search("Robustness", "body");
  assert.equal(before.coverage.pending, 1);
  assert.equal(before.total, 0);
  await key("k", 2);
  await waitFor(() =>
    read(
      `document.activeElement===document.querySelector(${JSON.stringify(libraryInput)})`,
    ),
  );
  await setValue(field, "body", true);
  await setValue(libraryInput, "Robustness");
  await waitFor(() =>
    read("document.body.innerText.includes('已索引文献中暂无匹配')"),
  );
  await click("建立全文索引");
  await waitFor(() =>
    read(
      "document.querySelector('.library-search-hit mark')?.textContent==='Robustness'",
    ),
  );
  const { total, hits, coverage } = await search("Robustness", "body");
  assert.equal(total, 1);
  assert.equal(coverage.indexed, 1);
  const { anchor, pageIndex } = hits[first.id][0];
  assert.equal(pageIndex, 63);
  assert.equal(anchor.quote, "Robustness");
  assert.equal((await search('nothing " OR *', "all")).total, 0);
  assert.equal((await search("Robustness", "metadata")).total, 0);
  assert.equal(
    (await search("Robustness", "body", { offset: 60 })).papers.length,
    0,
  );
  const hitsPage = (offset) =>
    ipc("search_document_hits", {
      requestId: randomUUID(),
      query: { id: first.id, query: "in context", field: "body", offset },
    });
  const group = await hitsPage(0);
  assert.equal(group.hits.length, 8);
  assert.equal(group.more, true);
  assert.equal((await hitsPage(8)).hits[0].pageIndex, 8);
  const findExact = (query, entireWord, caseSensitive) =>
    ipc("search_document", {
      requestId: randomUUID(),
      id: first.id,
      query,
      options: { entireWord, caseSensitive },
    });
  assert.equal((await findExact("robustness", true, false)).hits.length, 1);
  assert.equal((await findExact("robustness", true, true)).hits.length, 0);
  assert.equal((await findExact("robust", true, false)).hits.length, 0);
  await click("查看文献内命中", card);
  await waitFor(() =>
    read(
      "document.querySelector('.library-search-hit mark')?.textContent==='Robustness'",
    ),
  );

  await click("定位原文 ↗", card);
  await waitFor(() => read("document.body.innerText.includes('64 / 128')"));
  const saved = await ipc("create_annotation", {
    document: first.id,
    color: "mistBlue",
    note: "研究术语 Robustness",
    spans: [{ selection: { ...anchor } }],
  });
  assert.equal((await search("研究", "note")).total, 1);

  await key("f", 2);
  await waitFor(() =>
    read(
      `document.activeElement===document.querySelector(${JSON.stringify(findInput)})`,
    ),
  );
  await setValue(findInput, "Reading in context");
  await waitFor(() =>
    read(
      "document.querySelector('.find-count')?.textContent.includes('/ 128')",
    ),
  );
  await waitFor(() =>
    read("!!document.querySelector('.pdfViewer .highlight.selected')"),
  );
  await click("↓", "document.querySelector('.document-find')");
  await setValue(findInput, "Robustness");
  await waitFor(() =>
    read("document.querySelector('.find-count')?.textContent==='1 / 1'"),
  );
  await click("重排");
  await waitFor(() =>
    read(
      "document.querySelector('.reflow .find-match.current')?.textContent==='Robustness'",
    ),
  );
  if (process.env.CLOUDEA_UI_SCREENSHOTS === "1") {
    const { data } = await send("Page.captureScreenshot", { format: "png" });
    await writeFile(
      ".runtime/research-r1-find.png",
      Buffer.from(data, "base64"),
    );
  }
  await key("Escape");
  await waitFor(() =>
    read("!document.querySelector('.document-find,.find-match')"),
  );
  assert.equal(
    (await ipc("list_annotations", { document: first.id })).length,
    1,
  );
  await ipc("update_annotation", {
    document: first.id,
    id: saved.record.id,
    color: null,
    note: "对比结果",
  });
  assert.equal((await search("研究", "note")).total, 0);
  assert.equal((await search("对比", "note")).total, 1);
  await ipc("delete_annotation", { document: first.id, id: saved.record.id });
  assert.equal((await search("对比", "note")).total, 0);
  await click("← 返回书架");
  await waitFor(() =>
    read(`!!document.querySelector(${JSON.stringify(libraryInput)})`),
  );
  await setValue(libraryInput, "");
  await setValue(field, "all", true);
  await waitFor(() => read(`Boolean(${card})`));
  console.log(
    "Encrypted full-library and PDF/reflow search, exact anchor, note update, and permanent markup passed",
  );
}
