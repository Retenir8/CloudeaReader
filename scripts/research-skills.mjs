import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createHash } from "node:crypto";
import { liveModelRelay } from "./research-model-qa.mjs";
import { researchPaperFixture } from "./research-paper-fixture.mjs";

export async function checkReadingSkills({ read, send, waitFor, click, ipc }) {
  const textEndpoint = process.env.CLOUDEA_SKILL_TEXT_URL;
  if (!textEndpoint) return;
  const light = await liveModelRelay(textEndpoint);
  const deep = await liveModelRelay(textEndpoint);
  const vision = process.env.CLOUDEA_SKILL_VISION_URL
    ? await liveModelRelay(process.env.CLOUDEA_SKILL_VISION_URL)
    : undefined;
  const pet = "document.querySelector('.pet-bubble')";
  const select = async (skill) => {
    await click("学术阅读技能", pet);
    await click(skill, "document.querySelector('.skill-grid')");
  };
  const totals = () =>
    light.requests.length +
    deep.requests.length +
    (vision?.requests.length ?? 0);
  const profile = (tier, relay, model, supportsImages = false) =>
    ipc("save_ai_profile", {
      tier,
      key: null,
      profile: {
        protocol: "ollama",
        enabledOffline: true,
        baseUrl: relay.url,
        model,
        supportsImages,
      },
    });
  const setQuestion = (value) =>
    read(`(() => {
    const el = ${pet}.querySelector('textarea');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el,${JSON.stringify(value)});
    el.dispatchEvent(new Event('input',{bubbles:true}));
  })()`);
  const begin = () => click("预览发送内容", pet);
  const approve = () => click("确认发送", pet);
  const cancel = () => click("取消预览", pet);
  const list = await ipc("list_reading_skills", {});
  assert.equal(list.length, 8);
  const output = [];

  async function runSkill(title, relay, verify) {
    const count = totals();
    const oldTurns = await read(
      "document.querySelectorAll('.pet-turn').length",
    );
    await select(title);
    await begin();
    await waitFor(() =>
      read(
        `document.querySelector('.ai-address')?.textContent.includes(${JSON.stringify(relay.url)})`,
      ),
    );
    const disclosed = await read(
      "document.querySelector('.ai-preview pre').textContent",
    );
    assert.ok(disclosed.includes(title));
    assert.equal(totals(), count);
    await approve();
    await waitFor(async () => {
      const error = await read(
        "document.querySelector('.pet-bubble [role=alert]')?.textContent",
      );
      if (error) throw Error(`${title}: ${error}`);
      return read(
        `document.querySelector('.skill-answer')?.getAttribute('aria-label') === ${JSON.stringify(title)}`,
      );
    });
    const request = relay.requests.at(-1);
    assert.ok(request && totals() === count + 1);
    assert.equal(
      request.messages[0].content + "\n\n" + request.messages[1].content,
      disclosed,
    );
    const response = await read(
      "document.querySelector('.pet-turn').textContent",
    );
    const structured = await read(
      "!document.querySelector('.skill-answer').textContent.includes('未能验证结构')",
    );
    output.push({ title, structured, response });
    if (verify) verify(response, structured, oldTurns);
    console.log(`Live ${title}: ${structured ? "structured" : "fallback"}`);
  }

  try {
    await profile("light", light, "cloudea-skills-text");
    await profile("deep", deep, "cloudea-skills-text");
    const path = resolve(".runtime/research-skills-paper/calibration.pdf");
    await mkdir(resolve(".runtime/research-skills-paper"), { recursive: true });
    await writeFile(path, researchPaperFixture());
    if (await read("!!document.querySelector('.reading')"))
      await click("← 返回书架");
    await click("＋ 导入文献");
    await click("选择本地 PDF");
    execFileSync(
      "python",
      ["scripts/select-test-pdf.py", process.argv[3], path],
      { timeout: 15000 },
    );
    const card =
      "[...document.querySelectorAll('.paper-row')].find(item=>item.textContent.includes('A Calibration Pipeline for Text Labels'))";
    await waitFor(() => read(`!!${card}`));
    await click("打开原文", card);
    await waitFor(() => read("!!document.querySelector('.pdfViewer canvas')"));
    await click("重排");
    await waitFor(() =>
      read(
        "document.querySelector('.reflow article')?.textContent.includes('calibrator adjusts the score')",
      ),
    );
    const attach = async (query) => {
      await read(`(() => {
        const el = [...document.querySelectorAll('.reflow [data-reflow-text]')].find(item=>item.textContent.includes(${JSON.stringify(query)}));
        const range = document.createRange();
        range.selectNodeContents(el);
        getSelection().removeAllRanges();
        getSelection().addRange(range);
        el.dispatchEvent(new PointerEvent('pointerup',{bubbles:true}));
      })()`);
      await click("问金毛", "document.querySelector('.selection-tools')");
      await waitFor(() =>
        read(
          `document.querySelector('.pet-attachment blockquote')?.textContent.includes(${JSON.stringify(query)})`,
        ),
      );
    };
    await attach("calibrator adjusts the score");
    await select("段落总结");
    const beforeAbort = totals();
    await begin();
    await waitFor(() => read("!!document.querySelector('.ai-preview pre')"));
    assert.equal(totals(), beforeAbort);
    await approve();
    await waitFor(() => totals() === beforeAbort + 1);
    await click("停止", pet);
    await waitFor(() =>
      read(
        "document.querySelector('.pet-bubble footer')?.textContent.includes('预览发送内容')",
      ),
    );
    assert.equal(
      await read("document.querySelectorAll('.pet-turn').length"),
      0,
    );
    await runSkill("学术翻译", light);
    await setQuestion(
      "Define calibrator in this context. Use one short sentence per field.",
    );
    await runSkill("语境释义", light);
    await setQuestion(
      "Use one exact sentence from the evidence and one correctly indexed subject span.",
    );
    await runSkill("长难句拆解", deep);
    await attach("W is the weight");
    await setQuestion(
      "Quote y = W*x + b exactly. Keep the variable descriptions short.",
    );
    await runSkill("公式讲解", deep);
    await attach("encoder receives tokens");
    await setQuestion(
      "Summarize the encoder. If a detail is missing, use 未知.",
    );
    await runSkill("方法分析", deep);
    await setQuestion(
      "Explain the key claim briefly. The correct source ID is S1. Do not include any other number.",
    );
    await runSkill("段落总结", light, (answer) =>
      assert.match(answer, /encoder|编码/i),
    );
    await setQuestion(
      "Name one stated claim and one missing evaluation detail.",
    );
    await runSkill("批判性阅读", deep);
    await read(
      "document.querySelector('.pet-bubble button[aria-label=\"收起伴读宠物\"]').click()",
    );
    await click("查看原版");
    await read(
      "document.querySelector('.pdfViewer .page[data-page-number=\"2\"]').scrollIntoView()",
    );
    await waitFor(() =>
      read("document.querySelector('.reader-position')?.textContent==='2 / 3'"),
    );
    await click("阅读设置");
    await click("框选图像");
    const frame = await read(`(() => {
      const r=document.querySelector('.pdfViewer .page[data-page-number="2"]').getBoundingClientRect();
      return [r.x + r.width*.08, r.y + r.height*.151, r.x + r.width*.88, r.y + r.height*.289];
    })()`);
    const [x, y, toX, toY] = frame.map(Math.round);
    await send("Input.dispatchMouseEvent", {
      type: "mousePressed",
      button: "left",
      buttons: 1,
      x,
      y,
      clickCount: 1,
    });
    await send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      button: "left",
      buttons: 1,
      x: toX,
      y: toY,
    });
    await send("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      button: "left",
      buttons: 0,
      x: toX,
      y: toY,
      clickCount: 1,
    });
    await click("请金毛解读图表");
    await waitFor(() =>
      read(
        "document.querySelector('.pet-attachment')?.textContent.includes('局部图像')",
      ),
    );
    const figureOpt =
      "document.querySelector('.pet-attachment input[type=checkbox]')";
    assert.equal(await read(`${figureOpt}.checked`), false);
    await read(`${figureOpt}.click()`);
    const count = totals();
    await begin();
    await waitFor(async () => {
      const error = await read(
        "document.querySelector('.pet-bubble [role=alert]')?.textContent",
      );
      if (error) throw Error(`Caption-only preview: ${error}`);
      return read(
        "document.querySelector('.ai-preview')?.textContent.includes('本次仅发送图注或文字')",
      );
    });
    assert.equal(
      await read("!!document.querySelector('.ai-image-preview img')"),
      false,
    );
    assert.equal(totals(), count);
    await cancel();
    if (vision) {
      await profile("deep", vision, "cloudea-skills-vision", true);
      await setQuestion(
        "Describe the two boxes and arrow. Use the evidence S1 and keep the answer short.",
      );
      await begin();
      const approvedImage = await waitFor(async () => {
        const error = await read(
          "document.querySelector('.pet-bubble [role=alert]')?.textContent",
        );
        if (error) throw Error(`Vision preview: ${error}`);
        return read("document.querySelector('.ai-image-preview img')?.src");
      });
      assert.match(approvedImage, /^data:image\/jpeg;base64,/);
      const preview = await read(
        "document.querySelector('.ai-preview pre').textContent",
      );
      assert.equal(totals(), count);
      await approve();
      await waitFor(() =>
        read(
          "document.querySelector('.skill-answer')?.getAttribute('aria-label')==='图表解读'",
        ),
      );
      assert.equal(vision.requests.length, 1);
      const sent = vision.requests[0].messages;
      assert.equal(sent[0].content + "\n\n" + sent[1].content[0].text, preview);
      assert.equal(sent[1].content[1].image_url.url, approvedImage);
      const answer = await read(
        "document.querySelector('.pet-turn')?.textContent",
      );
      output.push({
        title: "图表解读",
        structured: !answer.includes("未能验证结构"),
        answer,
        imageHash: createHash("sha256")
          .update(Buffer.from(approvedImage.split(",")[1], "base64"))
          .digest("hex"),
      });
    }
    await writeFile(
      ".runtime/research-r7-model-evidence.json",
      JSON.stringify(output, null, 2),
    );
    console.log(
      "Live local models through production skill UI and confirmed scope:",
      output
        .map(
          (item) =>
            `${item.title} (${item.structured ? "structured" : "fallback"})`,
        )
        .join(", "),
    );
    const snapshot = await send("Page.captureScreenshot", { format: "png" });
    await writeFile(
      ".runtime/research-r7-skills.png",
      Buffer.from(snapshot.data, "base64"),
    );
  } finally {
    await ipc("remove_ai_profile", { tier: "light" });
    await ipc("remove_ai_profile", { tier: "deep" });
    light.close();
    deep.close();
    vision?.close();
  }
}
