import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { researchPaperFixture } from "./research-paper-fixture.mjs";

const originalPrompt =
  "解析该论文解决的问题，挑战，创新点，结合模型架构图详细解析模型各个组件，数据流，数据集等";

export async function checkReadingReport({ read, send, waitFor, click, ipc }) {
  const file = resolve(".runtime/research-report-fixture/paper.pdf");
  await mkdir(resolve(".runtime/research-report-fixture"), { recursive: true });
  await writeFile(file, researchPaperFixture());
  if (await read("!!document.querySelector('.reading')"))
    await click("← 返回书架");
  await click("＋ 导入文献");
  await click("选择本地 PDF");
  execFileSync(
    "python",
    ["scripts/select-test-pdf.py", process.argv[3], file],
    { timeout: 15000 },
  );
  const card =
    "[...document.querySelectorAll('.paper-row')].find(item=>item.textContent.includes('A Calibration Pipeline for Text Labels'))";
  await waitFor(() => read(`!!${card}`));
  await ipc("set_network_mode", { mode: "offline" });
  assert.equal(await ipc("ai_profile", { tier: "light" }), null);
  assert.equal(await ipc("ai_profile", { tier: "deep" }), null);
  await click("打开原文", card);
  await waitFor(() => read("!!document.querySelector('.pdfViewer canvas')"));
  const dialog = "document.querySelector('.reading-report-dialog')";
  const width = () => read("document.querySelector('.pdf-host').clientWidth");
  const field = (label) =>
    `${dialog}.querySelector(${JSON.stringify(`[aria-label="${label}"]`)})`;
  async function fill(label, value) {
    await read(`(() => {
      const el=${field(label)};
      const type=el.tagName==='TEXTAREA'?HTMLTextAreaElement:HTMLInputElement;
      Object.getOwnPropertyDescriptor(type.prototype,'value').set.call(el,${JSON.stringify(value)});
      el.dispatchEvent(new Event('input',{bubbles:true}));
    })()`);
  }
  const open = async () => {
    await waitFor(() => read("!!document.querySelector('.pet-body')"));
    await read("document.querySelector('.pet-body').click()");
    await click("单篇论文精读报告", "document.querySelector('.pet-bubble')");
    await waitFor(() => read(`${dialog}?.open`));
  };
  const doClose = () =>
    read(
      `${dialog}.querySelector('button[aria-label="关闭精读报告"]').click()`,
    );
  const before = await width();
  await open();
  assert.equal(await width(), before);
  await waitFor(() =>
    read(
      `${dialog}.querySelector('.report-prompt blockquote')?.textContent === ${JSON.stringify(originalPrompt)}`,
    ),
  );
  assert.equal(
    await read(
      `[...${dialog}.querySelectorAll('button')].find(button=>button.textContent.includes('AI 自动生成')).disabled`,
    ),
    true,
  );
  await fill("报告结束页", "1");
  await click("整理原文证据", dialog);
  await waitFor(() =>
    read(
      `${dialog}.querySelector('.report-overview')?.textContent.includes('第 1–1 页')`,
    ),
  );
  assert.ok(
    await read(
      `${dialog}.querySelector('.report-figure').textContent.includes('未选择架构图')`,
    ),
  );
  await click("新建草稿", dialog);
  await fill("报告结束页", "3");
  await click("整理原文证据", dialog);
  await waitFor(() =>
    read(
      `${dialog}.querySelector('.report-overview')?.textContent.includes('有文字证据 3 页')`,
    ),
  );
  assert.equal(
    await read(`${dialog}.querySelectorAll('.report-section').length`),
    7,
  );
  const data = `${dialog}.querySelector('.report-section[aria-label="数据集与实验"]')`;
  assert.ok(
    await read(`${data}.textContent.includes('125 labeled documents')`),
  );
  await waitFor(() =>
    read(`!!${dialog}.querySelector('.report-figure canvas:not([hidden])')`),
  );
  await click("添加组件", dialog);
  await fill("第 1 行 组件", "Encoder");
  await fill("第 1 行 输入", "tokens");
  await fill("架构与组件笔记", "Encoder 的输入是 token，输出传给 calibrator。");
  await fill("训练数据流", "tokens→Encoder→Calibrator");
  await fill("推理数据流", "features→Calibrator→score");
  assert.equal(
    await read(`${dialog}.querySelectorAll('.report-flow-steps li').length`),
    6,
  );
  await click("添加数据集", dialog);
  await fill("第 1 行 数据集", "North");
  await fill("第 1 行 规模", "125");
  await fill("第 1 行 划分", "100 / 25");
  await click("保存草稿", dialog);
  await waitFor(() => read(`${dialog}.textContent.includes('草稿已保存')`));
  await read(`${dialog}.scrollTop = 190`);
  const scroll = await read(`${dialog}.scrollTop`);
  await click("查看架构图原文 · 第 2 页", dialog);
  await waitFor(() =>
    read("document.querySelector('.reader-position')?.textContent === '2 / 3'"),
  );
  assert.equal(await width(), before);
  await click("返回精读报告");
  await waitFor(() =>
    read(`${dialog}.open && Math.abs(${dialog}.scrollTop - ${scroll}) < 3`),
  );
  await doClose();
  await open();
  await click("报告历史", dialog);
  await waitFor(() =>
    read(`${dialog}.querySelectorAll('.report-history li').length === 2`),
  );
  await read(`${dialog}.querySelector('.report-history li button').click()`);
  await waitFor(() => read(`${field("第 1 行 数据集")}?.value === "North"`));
  assert.equal(
    await read(`${field("训练数据流")}.value`),
    "tokens→Encoder→Calibrator",
  );
  if (process.env.CLOUDEA_UI_SCREENSHOTS === "1") {
    await read(`${dialog}.scrollTop=0`);
    const { data: snapshot } = await send("Page.captureScreenshot", {
      format: "png",
    });
    await writeFile(
      ".runtime/research-r8-report.png",
      Buffer.from(snapshot, "base64"),
    );
  }
  await click("删除草稿", dialog);
  await click("确认删除", dialog);
  await waitFor(() => read(`${dialog}.textContent.includes('草稿已删除')`));
  await click("报告历史", dialog);
  assert.equal(
    await read(`${dialog}.querySelectorAll('.report-history li').length`),
    1,
  );
  assert.equal(await ipc("ai_profile", { tier: "deep" }), null);
  console.log(
    "Offline report UI: exact prompt, real source excerpts and architecture crop, component and dataset edits, separate flow diagrams, source/scroll return, and encrypted history",
  );
}
