import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { checkResearchSearch } from "./research-search.mjs";
import { checkReaderNavigation } from "./research-navigation.mjs";
import { checkRealTranslation } from "./research-translation.mjs";
import { checkAnnotatedExport } from "./research-export.mjs";
import { checkResearchTabs } from "./research-tabs.mjs";
import { checkResearchOcr } from "./research-ocr.mjs";
import { checkReadingSkills } from "./research-skills.mjs";
import { checkReadingReport } from "./research-report.mjs";

export async function checkReaderRefinements({
  read,
  send,
  waitFor,
  click,
  ipc,
  card,
}) {
  if (process.env.CLOUDEA_SMOKE_REPORT_ONLY === "1") {
    await checkReadingReport({ read, send, waitFor, click, ipc });
    return;
  }
  if (process.env.CLOUDEA_SMOKE_OCR_ONLY === "1") {
    await checkResearchOcr({ read, send, waitFor, click, ipc });
    return;
  }
  if (process.env.CLOUDEA_SMOKE_SKILLS_ONLY === "1") {
    await checkReadingSkills({ read, send, waitFor, click, ipc });
    return;
  }
  await checkResearchSearch({ read, send, waitFor, click, ipc, card });
  await checkReaderNavigation({ read, send, waitFor, click, ipc, card });
  if (process.env.CLOUDEA_TRANSLATION_QA_URL)
    await checkRealTranslation({ read, send, waitFor, click, ipc, card });
  await checkAnnotatedExport({ read, send, waitFor, click, ipc, card });
  const original = await ipc("get_shortcuts", {});
  const model = "refinement-test";
  const requests = [];
  let lateResponse;
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    requests.push(JSON.parse(Buffer.concat(chunks)).messages[1].content);
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    if (requests.at(-1).includes("延迟返回隔离检查")) {
      response.flushHeaders();
      lateResponse = response;
      return;
    }
    const data = {
      choices: [{ delta: { content: `第 ${requests.length} 轮答案` } }],
    };
    response.end(`data: ${JSON.stringify(data)}\n\ndata: [DONE]\n\n`);
  });
  const activePet = "!!document.querySelector('.pet-bubble')";
  const setQuestion = (question) =>
    read(`(() => {
    const input = document.querySelector('.pet-bubble textarea');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, ${JSON.stringify(question)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  async function openAtPage64() {
    await click("打开原文", card);
    await waitFor(() => read("!!document.querySelector('.pdfViewer canvas')"));
    await read(
      `document.querySelector('.pdfViewer .page[data-page-number="64"]').scrollIntoView()`,
    );
    await waitFor(() => read("document.body.innerText.includes('64 / 128')"));
  }
  async function drag(x, y, endX, endY) {
    await send("Input.dispatchMouseEvent", {
      type: "mousePressed",
      x,
      y,
      button: "left",
      buttons: 1,
      clickCount: 1,
    });
    await send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: endX,
      y: endY,
      button: "left",
      buttons: 1,
    });
    await send("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x: endX,
      y: endY,
      button: "left",
      buttons: 0,
      clickCount: 1,
    });
  }
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    await ipc("save_ai_profile", {
      tier: "light",
      key: null,
      profile: {
        protocol: "ollama",
        model,
        enabledOffline: true,
        baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
      },
    });
    await click("设置");
    await waitFor(() =>
      read(
        `!!document.querySelector('button[aria-label="设置金毛伴读快捷键"]')`,
      ),
    );
    await read(`(() => {
      const button = document.querySelector('button[aria-label="设置金毛伴读快捷键"]');
      button.focus();
      button.click();
    })()`);
    await waitFor(() =>
      read(
        `document.querySelector('button[aria-label="设置金毛伴读快捷键"]').getAttribute('aria-pressed') === 'true'`,
      ),
    );
    await read(
      `document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'm', code: 'KeyM', altKey: true, bubbles: true, cancelable: true }))`,
    );
    await waitFor(
      async () => (await ipc("get_shortcuts", {})).pet === "Alt+KeyM",
    );
    await click("文献库");
    await send("Emulation.setDeviceMetricsOverride", {
      width: 1440,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await openAtPage64();
    await read(
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'm', code: 'KeyM', altKey: true, bubbles: true, cancelable: true }))`,
    );
    await waitFor(() => read(activePet));
    await read("document.querySelector('.pet-body').click()");
    await waitFor(() => read(`!(${activePet})`));

    const petCenter = await read(`(() => {
      const r = document.querySelector('.pet-body').getBoundingClientRect();
      return [r.left+r.width/2,r.top+r.height/2];
    })()`);
    await drag(...petCenter, 1200, 240);
    await waitFor(() =>
      read("document.querySelector('.companion').dataset.placed==='true'"),
    );
    assert.equal(await read(activePet), false);
    await waitFor(
      async () => (await ipc("get_pet_preferences", {})).position?.y < 0.5,
    );

    const pdfWidth = () =>
      read(
        `document.querySelector('.pdfViewer .page[data-page-number="64"]').clientWidth`,
      );
    const initial = await pdfWidth();
    for (let i = 0; i < 2; i++) {
      const previous = await pdfWidth();
      const event =
        "document.querySelector('.pdf-host').dispatchEvent(new WheelEvent('wheel',{deltaY:-75,ctrlKey:true,clientX:720,clientY:450,bubbles:true,cancelable:true}))";
      assert.equal(await read(event), false);
      await waitFor(async () => (await pdfWidth()) > previous);
    }
    assert.ok((await pdfWidth()) > initial);
    await read(
      `window.dispatchEvent(new KeyboardEvent('keydown',{key:'0',code:'Digit0',ctrlKey:true,bubbles:true,cancelable:true}))`,
    );
    await waitFor(() =>
      read(
        "!document.querySelector('.reading').classList.contains('manual-zoom')",
      ),
    );
    await read(
      `document.querySelector('.pdfViewer .page[data-page-number="64"]').scrollIntoView()`,
    );
    await waitFor(() => read("document.body.innerText.includes('64 / 128')"));

    await click("重排");
    await waitFor(() =>
      read(
        `[...document.querySelectorAll('.reference-link')].some(el=>el.textContent==='Figure 2')`,
      ),
    );
    await read(`(() => {
      const link = [...document.querySelectorAll('.reference-link')].find(el=>el.textContent==='Figure 2');
      const range = document.createRange();range.selectNodeContents(link);
      getSelection().removeAllRanges();getSelection().addRange(range);
      link.dispatchEvent(new PointerEvent('pointerup', {bubbles:true}));
    })()`);
    await waitFor(() =>
      read(
        "document.querySelectorAll('.selection-actions button').length === 4",
      ),
    );
    await click("更多", "document.querySelector('.selection-tools')");
    await click("查看图像", "document.querySelector('.selection-tools')");
    const renderedPicture =
      "document.querySelector('.reference-card canvas:not([hidden])')?.width > 100";
    await waitFor(() => read(renderedPicture));
    assert.ok(
      await read(`(() => {
      const canvas = document.querySelector('.reference-card canvas');
      const data = canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;
      return data.some((value,i)=>i%4===0 && value>120 && value<245 && data[i+2]>value);
    })()`),
      "preview contains actual coloured vector graphics",
    );
    await click("查看原文 · 第 65 页");
    await waitFor(() =>
      read(`document.querySelector('.reference-card')?.dataset.enlarged === 'true' &&
      !!document.querySelector('.page[data-page-number="65"] .source-highlight')`),
    );
    await click("返回阅读位置");
    await waitFor(() => read("!!document.querySelector('.reflow')"));

    const documentId = (await ipc("list_documents", {}))[0].id;
    for (const [label, key, page] of [
      ["Table II", "table:ii", 66],
      ["Table III", "table:iii", 67],
    ]) {
      await waitFor(() =>
        read(
          `[...document.querySelectorAll('.reference-link')].some(link => link.textContent === ${JSON.stringify(label)})`,
        ),
      );
      await read(`(() => {
        const link = [...document.querySelectorAll('.reference-link')].find(el => el.textContent === ${JSON.stringify(label)});
        const range = document.createRange();
        range.selectNodeContents(link);
        getSelection().removeAllRanges();
        getSelection().addRange(range);
        link.dispatchEvent(new PointerEvent('pointerup', {bubbles:true}));
      })()`);
      await click("更多", "document.querySelector('.selection-tools')");
      await click("查看表格", "document.querySelector('.selection-tools')");
      const target = await ipc("get_reference_target", { id: documentId, key });
      assert.equal(target.anchor.pageIndex, page - 1);
      assert.ok(target.region, label + " has a real table region");
      const { x, y, w, h } = target.region;
      if (page === 66) {
        assert.ok(
          x < 0.07 && x + w > 0.66 && y < 0.18 && y + h > 0.32 && y + h < 0.34,
          "ruled crop includes every data row and excludes the next table: " +
            JSON.stringify(target.region),
        );
      } else {
        assert.ok(
          x < 0.07 && x + w < 0.49 && y < 0.2 && y + h < 0.32,
          "borderless crop includes aligned rows and excludes adjacent prose: " +
            JSON.stringify(target.region),
        );
      }
      await waitFor(() => read(renderedPicture));
      await click(`查看原文 · 第 ${page} 页`);
      await waitFor(() =>
        read(`document.querySelector('.reference-card')?.dataset.enlarged === 'true' &&
        !!document.querySelector('.page[data-page-number="${page}"] .source-highlight')`),
      );
      await click("返回阅读位置");
      await waitFor(() => read("!!document.querySelector('.reflow')"));
    }
    console.log(
      "Ruled and borderless tables on different pages pass tight crop, enlargement, jump and return",
    );

    await click("查看原版");
    await click("阅读设置");
    await click("框选图像");
    const points = await read(`(() => {
      const page = document.querySelector('.pdfViewer .page[data-page-number="64"]').getBoundingClientRect();
      return [page.x + page.width * .06, 95, page.x + page.width * .40, 180];
    })()`);
    await drag(...points);
    await waitFor(() => read(renderedPicture));
    assert.ok(
      await read(
        "document.querySelector('.reference-card')?.dataset.enlarged==='true'",
      ),
    );
    await read(
      "document.querySelector('.reference-card button[aria-label]').click()",
    );

    await read("document.querySelector('.pet-body').click()");
    await waitFor(() => read(activePet));
    await setQuestion("请概括第一个结果");
    await click("预览发送内容");
    await click("确认发送");
    await waitFor(() =>
      read(
        "document.querySelector('.pet-answer')?.textContent === '第 1 轮答案'",
      ),
    );
    await read(
      "document.querySelector('.ai-choices input[type=checkbox]').click()",
    );
    await setQuestion("可以补充吗");
    await click("预览发送内容");
    await waitFor(() =>
      read(
        "document.querySelector('.ai-preview pre')?.textContent.includes('请概括第一个结果')",
      ),
    );
    assert.equal(requests.length, 1);
    await click("确认发送");
    await waitFor(() =>
      read(
        "document.querySelector('.pet-answer')?.textContent === '第 2 轮答案'",
      ),
    );
    assert.ok(requests[1].includes("请概括第一个结果"));
    await click("← 返回书架");
    await click("打开原文", card);
    await waitFor(() =>
      read("document.querySelector('.companion')?.dataset.placed==='true'"),
    );
    await read("document.querySelector('.pet-body').click()");
    await click("对话记录 · 2 轮");
    await waitFor(() =>
      read("document.querySelectorAll('.pet-turn').length === 2"),
    );
    assert.equal(
      await read("document.querySelector('.pet-question').textContent"),
      "请概括第一个结果",
    );
    console.log(
      "Custom shortcut, wheel zoom, persisted pet drag, vector figure preview, manual crop, and encrypted multi-turn history passed",
    );
    await checkResearchTabs({
      read,
      send,
      waitFor,
      click,
      ipc,
      card,
      setQuestion,
      lateReceived: () => !!lateResponse,
      sendLate: () =>
        lateResponse.end(
          'data: {"choices":[{"delta":{"content":"旧文献迟到答案"}}]}\n\ndata: [DONE]\n\n',
        ),
    });
  } finally {
    await ipc("set_shortcuts", { shortcuts: original });
    await ipc("remove_ai_profile", { tier: "light" });
    server.closeAllConnections();
    server.close();
  }
  await click("← 返回书架");
  await click("返回阅读标签");
  await waitFor(() => read("!!document.querySelector('.pet-body')"));
  await read("document.querySelector('.pet-body').click()");
  await click("学术阅读技能", "document.querySelector('.pet-bubble')");
  await waitFor(() =>
    read("document.querySelectorAll('.skill-grid button').length === 8"),
  );
  await click("方法分析", "document.querySelector('.skill-grid')");
  assert.equal(
    await read("document.querySelector('.skill-current')?.textContent.trim()"),
    "方法分析",
  );
  assert.ok(
    await read(
      "document.querySelector('.pet-bubble')?.textContent.includes('配置 AI 模型')",
    ),
  );
  await read(
    "document.querySelector('.pet-bubble header button[aria-label]').click()",
  );
  await checkResearchOcr({ read, send, waitFor, click, ipc });
  await checkReadingSkills({ read, send, waitFor, click, ipc });
}
