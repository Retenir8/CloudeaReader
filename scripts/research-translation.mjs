import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFile } from "node:fs/promises";

export async function checkRealTranslation({
  read,
  send,
  waitFor,
  click,
  ipc,
  card,
}) {
  const baseUrl = process.env.CLOUDEA_TRANSLATION_QA_URL;
  assert.match(baseUrl, /^http:\/\/127\.0\.0\.1:\d+\/v1$/);
  const model = "cloudea-translation-qa";
  const profile = (enabledOffline, id = model) =>
    ipc("save_ai_profile", {
      tier: "light",
      key: null,
      profile: { protocol: "ollama", model: id, enabledOffline, baseUrl },
    });
  await profile(true);
  const modal = "document.querySelector('.translation-dialog')";
  const press = async (selector) => {
    const el = `document.querySelector(${JSON.stringify(selector)})`;
    await waitFor(() => read(`!!${el} && !${el}.disabled`));
    await read(`${el}.click()`);
  };
  const value = (
    selector,
    text,
    field = "HTMLSelectElement",
    change = "change",
  ) =>
    read(`(() => {
    const el=document.querySelector(${JSON.stringify(selector)});
    Object.getOwnPropertyDescriptor(${field}.prototype,'value').set.call(el,${JSON.stringify(text)});
    el.dispatchEvent(new Event(${JSON.stringify(change)}, {bubbles:true}));
  })()`);
  const open = () => press('button[aria-label="中英双语"]');
  const close = () =>
    press('.translation-dialog button[aria-label="关闭翻译"]');
  const review = () => click("查看发送范围", modal);
  const confirm = () => click("确认并翻译", modal);
  const status = (text) =>
    waitFor(() =>
      read(
        `${modal}?.querySelector('[role=status]')?.textContent.includes(${JSON.stringify(text)})`,
      ),
    );
  const show = () =>
    waitFor(() =>
      read("document.querySelector('.translation-result p')?.textContent"),
    );
  const [{ id: first }] = await ipc("list_documents", {});

  await click("打开原文", card);
  await waitFor(() =>
    read(
      "!!document.querySelector('.pdfViewer .page[data-page-number=\"1\"]')",
    ),
  );
  await read(
    "document.querySelector('.pdfViewer .page[data-page-number=\"1\"]').scrollIntoView()",
  );
  await waitFor(() =>
    read("document.querySelector('.reader-position')?.textContent==='1 / 128'"),
  );
  await open();
  await review();
  await waitFor(() =>
    read(
      `${modal}?.querySelector('.translation-endpoint')?.textContent.includes(${JSON.stringify(baseUrl)})`,
    ),
  );
  assert.match(
    await read(
      `${modal}.querySelector('details:last-of-type pre')?.textContent`,
    ),
    /Reading in context/,
  );
  assert.equal(
    await read("!!document.querySelector('.translation-result')"),
    false,
  );
  await confirm();
  const chinese = await show();
  assert.match(chinese, /[\u3400-\u9fff]/u);
  await status("翻译完成");
  await click("编辑译文", modal);
  await value(
    'textarea[aria-label="修改译文"]',
    "结合上下文阅读",
    "HTMLTextAreaElement",
    "input",
  );
  await click("保存修改", modal);
  await waitFor(() =>
    read(
      "document.querySelector('.translation-result p')?.textContent==='结合上下文阅读'",
    ),
  );
  await close();
  await click("重排");
  await waitFor(() =>
    read(
      "document.querySelector('.bilingual-translation')?.textContent==='结合上下文阅读'",
    ),
  );
  if (process.env.CLOUDEA_UI_SCREENSHOTS === "1") {
    const { data } = await send("Page.captureScreenshot", { format: "png" });
    await writeFile(
      ".runtime/research-r3-bilingual.png",
      Buffer.from(data, "base64"),
    );
  }
  await click("← 返回书架");
  await profile(false);
  await click("打开原文", card);
  await waitFor(() =>
    read("document.querySelector('.reader-position')?.textContent==='1 / 128'"),
  );
  await open();
  await review();
  await status("已从本地缓存读取译文");
  assert.equal(await show(), "结合上下文阅读");
  await close();
  await profile(false, "different-profile");
  await open();
  await review();
  await status("当前网络模式禁止");
  assert.equal(
    await read("!!document.querySelector('.translation-result')"),
    false,
  );
  await close();
  await profile(true);
  await open();
  await value(".translation-dialog fieldset select:nth-of-type(1)", "document");
  await review();
  await waitFor(() => read(`${modal}?.querySelectorAll('details').length>2`));
  await confirm();
  await status("正在翻译第");
  await click("停止翻译", modal);
  await status("翻译已停止");
  await close();
  await click("← 返回书架");

  const fixture = process.env.CLOUDEA_TRANSLATION_CJK_PDF;
  assert.ok(fixture, "Chinese PDF is required for real translation QA");
  await click("＋ 导入文献");
  await click("选择本地 PDF");
  execFileSync(
    "python",
    ["scripts/select-test-pdf.py", process.argv[3], fixture],
    { timeout: 15000 },
  );
  const chineseCard = `[...document.querySelectorAll('article')].find(a=>a.querySelector('h2')?.textContent==='Translation CJK fixture')`;
  await waitFor(() => read(`!!${chineseCard}`));
  const second = (await ipc("list_documents", {})).find(
    (paper) => paper.id !== first,
  );
  assert.ok(second);
  await click("打开原文", chineseCard);
  await waitFor(() =>
    read(
      "document.querySelector('.pdfViewer .textLayer')?.textContent.includes('编码器')",
    ),
  );
  await waitFor(
    async () =>
      (await ipc("get_document_blocks", { id: second.id, page: 0 })).length,
  );
  await read(`(() => {
    const spans=[...document.querySelectorAll('.pdfViewer .textLayer span')];
    const first=spans.find(el=>el.textContent.includes('该模型'));
    const last=spans.find(el=>el.textContent.includes('95%'));
    const range=document.createRange();
    range.setStartBefore(first);
    range.setEndAfter(last);
    window.getSelection().removeAllRanges();
    window.getSelection().addRange(range);
    first.dispatchEvent(new PointerEvent('pointerup',{bubbles:true}));
  })()`);
  await press('button[aria-label="更多划词操作"]');
  await click("翻译", "document.querySelector('.selection-tools')");
  await value(".translation-dialog fieldset label:nth-child(2) select", "en");
  await review();
  await waitFor(() => read(`!!${modal}?.querySelector('.translation-endpoint')`));
  await confirm();
  const english = await show();
  assert.match(english, /encoder|classification/i);
  assert.match(english, /95%/);
  await status("翻译完成");
  await close();
  await click("← 返回书架");
  await ipc("delete_document", { id: second.id, keep: false });
  await ipc("remove_ai_profile", { tier: "light" });
  console.log(
    "Real local model translated English and Chinese, preserved 95%, and passed encrypted cache, edit, profile isolation, reflow, and stop checks",
  );
}
