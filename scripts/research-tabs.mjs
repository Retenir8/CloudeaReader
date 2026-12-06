import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";

export async function checkResearchTabs({
  read,
  send,
  waitFor,
  click,
  ipc,
  card,
  setQuestion,
  lateReceived,
  sendLate,
}) {
  const documents = await ipc("list_documents", {});
  assert.equal(documents.length, 1);
  const [first] = documents;
  await click("← 返回书架");
  await click("＋ 导入文献");
  await click("选择本地 PDF");
  execFileSync(
    "python",
    [
      "scripts/select-test-pdf.py",
      process.argv[3],
      resolve("public/specimen.pdf"),
    ],
    { timeout: 15000 },
  );
  await waitFor(() => read("document.body.innerText.includes('已加入书架')"));
  const second = (await ipc("list_documents", {})).find(
    ({ id }) => id !== first.id,
  );
  assert.ok(second?.title);
  const pane = (id) =>
    `document.querySelector('.reader-pane[data-document="${id}"]')`;
  const left = pane(first.id);
  const right = pane(second.id);
  const inPane = (scope, selector) =>
    `${scope}?.querySelector(${JSON.stringify(selector)})`;
  const focus = async (scope) => {
    await read(
      `${scope}.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}))`,
    );
    await waitFor(() =>
      read(`${scope}?.classList.contains('reader-pane-focused')`),
    );
  };
  const tab = (title) => click(title, "document.querySelector('.reader-tabs')");
  const waitPosition = (scope, label) =>
    waitFor(() =>
      read(
        `${inPane(scope, ".reader-position")}?.textContent === ${JSON.stringify(label)}`,
      ),
    );
  const runFind = async (scope, query) => {
    await focus(scope);
    if (!(await read(`!!${inPane(scope, ".document-find")}`)))
      await click("查找", scope);
    await read(`(() => {
      const input = ${inPane(scope, 'input[aria-label="查找正文"]')};
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,${JSON.stringify(query)});
      input.dispatchEvent(new Event('input',{bubbles:true}));
    })()`);
    await waitFor(() =>
      read(
        `/^[0-9]+ \\/ [1-9]/.test(${inPane(scope, ".find-count")}?.textContent)`,
      ),
    );
  };
  const pageWidth = (scope, n) =>
    read(
      `${inPane(scope, `.pdfViewer .page[data-page-number="${n}"]`)}?.getBoundingClientRect().width`,
    );
  const hostScroll = (scope) =>
    read(`${inPane(scope, ".pdf-host")}?.scrollTop`);
  const activeMs = async (id) => (await ipc("reading_detail", { id })).activeMs;
  await click("打开原文", card);
  await waitFor(() => read(`!!${inPane(left, ".textLayer span")}`));
  await click("阅读设置", left);
  await click("文献标签与对照", left);
  await click("对照阅读");
  await click(second.title, "document.querySelector('.reader-picker')");
  await waitFor(() =>
    read(
      `${inPane(right, ".textLayer")}?.textContent.includes('Reading in context')`,
    ),
  );
  await waitPosition(right, "1 / 1");
  await focus(left);
  await read(
    `${inPane(left, '.pdfViewer .page[data-page-number="64"]')}.scrollIntoView()`,
  );
  await waitPosition(left, "64 / 128");
  const initialRightWidth = await pageWidth(right, 1);
  const initialLeftWidth = await pageWidth(left, 64);
  const [x, y] =
    await read(`(() => {const r=${inPane(left, ".pdf-host")}.getBoundingClientRect();
    return [r.left + r.width / 2, r.top + 80]})()`);
  await send("Input.dispatchMouseEvent", {
    type: "mouseWheel",
    x,
    y,
    deltaX: 0,
    deltaY: -220,
    modifiers: 2,
  });
  await waitFor(async () => (await pageWidth(left, 64)) > initialLeftWidth);
  assert.equal(await pageWidth(right, 1), initialRightWidth);
  const scroll = await hostScroll(left);
  await runFind(right, "keeps its place");
  assert.equal(await hostScroll(left), scroll);
  await runFind(left, "Robustness");
  await waitPosition(left, "64 / 128");
  assert.equal(
    await read(`${inPane(right, 'input[aria-label="查找正文"]')}.value`),
    "keeps its place",
  );
  assert.equal(await read("document.querySelectorAll('.companion').length"), 1);
  assert.ok(await read(`!!${inPane(left, ".companion")}`));
  await read(`${inPane(left, ".pet-body")}.click()`);
  await waitFor(() => read(`!!${inPane(left, ".pet-bubble textarea")}`));
  await setQuestion("延迟返回隔离检查");
  await click("预览发送内容", left);
  await click("确认发送", left);
  await waitFor(lateReceived);
  const pid = Number(process.argv[3]);
  assert.ok(Number.isInteger(pid) && pid > 0);
  execFileSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `$activator = New-Object -ComObject WScript.Shell; [void]$activator.AppActivate(${pid})`,
    ],
    { timeout: 6000 },
  );
  await send("Page.bringToFront", {});
  const firstReading = await activeMs(first.id);
  const beforeSeconds = await activeMs(second.id);
  await waitFor(async () => (await activeMs(first.id)) > firstReading);
  assert.equal(await activeMs(second.id), beforeSeconds);
  await focus(right);
  await waitFor(() =>
    read(
      `!!${inPane(right, ".pet-body")} && !${inPane(right, 'button[aria-label="中英双语"]')}.disabled`,
    ),
  );
  const afterSwitch = await activeMs(first.id);
  sendLate();
  await read(`${inPane(right, ".pet-body")}.click()`);
  await waitFor(() => read(`!!${inPane(right, ".pet-bubble textarea")}`));
  assert.equal(
    await read(`${right}.textContent.includes('旧文献迟到答案')`),
    false,
  );
  assert.equal(await read(`!!${inPane(right, ".pet-turn")}`), false);
  await waitFor(async () => (await activeMs(second.id)) > beforeSeconds);
  assert.equal(await activeMs(first.id), afterSwitch);
  if (process.env.CLOUDEA_UI_SCREENSHOTS === "1") {
    const { data } = await send("Page.captureScreenshot", { format: "png" });
    await writeFile(
      ".runtime/research-r5-split.png",
      Buffer.from(data, "base64"),
    );
  }
  await send("Emulation.setDeviceMetricsOverride", {
    width: 800,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await waitFor(() =>
    read(
      `${right}.getBoundingClientRect().top > ${left}.getBoundingClientRect().top + 100`,
    ),
  );
  await waitPosition(left, "64 / 128");
  await send("Emulation.clearDeviceMetricsOverride");
  await focus(right);
  await click("退出对照");
  assert.equal(
    await read("document.querySelectorAll('.reader-pane').length"),
    1,
  );
  assert.equal(await read(`!!${left}`), false);
  await tab(first.title);
  await waitPosition(left, "64 / 128");
  assert.equal(
    await read(`${inPane(left, 'input[aria-label="查找正文"]')}.value`),
    "Robustness",
  );
  assert.ok(
    await read("document.querySelectorAll('.pdfViewer canvas').length < 20"),
  );
  await read(`${inPane(left, 'button[aria-label="关闭查找"]')}.click()`);
  await click("重排", left);
  await waitFor(() =>
    read(
      `${inPane(left, ".reflow article")}?.textContent.includes('Robustness')`,
    ),
  );
  await tab(second.title);
  await waitPosition(right, "1 / 1");
  await tab(first.title);
  await waitFor(() =>
    read(
      `${inPane(left, ".reflow article")}?.textContent.includes('Robustness')`,
    ),
  );
  await read(`(() => {
    const sentence = [...${left}.querySelectorAll('[data-reflow-text]')].find(item=>item.textContent.startsWith('Robustness'));
    const range = document.createRange();
    range.selectNodeContents(sentence);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
    sentence.dispatchEvent(new PointerEvent('pointerup',{bubbles:true}));
  })()`);
  await click("批注", left);
  await read(`(() => {
    const draft = ${inPane(left, ".note-editor textarea")};
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(draft,'未提交的复核记录');
    draft.dispatchEvent(new Event('input',{bubbles:true}));
  })()`);
  await tab(second.title);
  await waitFor(() =>
    read(
      "document.querySelector('.reader-workspace-note')?.textContent.includes('保存或取消')",
    ),
  );
  assert.ok(await read(`!!${inPane(left, ".note-editor")}`));
  await click("取消", left);
  await click("放弃修改", left);
  await waitFor(() => read(`!${inPane(left, ".note-editor")}`));
  await read(
    `document.querySelector(${JSON.stringify(`button[aria-label="关闭标签 ${second.title}"]`)}).click()`,
  );
  assert.equal(
    await read("document.querySelectorAll('.reader-tab').length > 1"),
    false,
  );
  await click("← 返回书架", left);
  await click("返回阅读标签");
  await waitFor(() => read(`!!${inPane(left, ".reflow")}`));
  if (process.env.CLOUDEA_UI_SCREENSHOTS === "1") {
    const { data } = await send("Page.captureScreenshot", { format: "png" });
    await writeFile(
      ".runtime/research-r5-restored.png",
      Buffer.from(data, "base64"),
    );
  }
  console.log(
    "Two imported PDFs: split focus, independent scroll, Ctrl+wheel, search, narrow layout, canvas eviction and tab restoration passed",
  );
}
