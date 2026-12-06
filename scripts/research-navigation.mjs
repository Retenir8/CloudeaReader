import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";

export async function checkReaderNavigation({
  read,
  send,
  waitFor,
  click,
  ipc,
  card,
}) {
  const activate = async (selector) => {
    const expression = `document.querySelector(${JSON.stringify(selector)})`;
    await waitFor(() =>
      read(`Boolean(${expression} && !${expression}.disabled)`),
    );
    await read(`${expression}.click()`);
  };
  const page = (n) =>
    waitFor(() =>
      read(
        `document.querySelector('.reader-position')?.textContent==='${n} / 128'`,
      ),
    );
  const field = 'input[aria-label="书签名称"]';
  async function name(value) {
    await waitFor(() =>
      read(`Boolean(document.querySelector(${JSON.stringify(field)}))`),
    );
    await read(`(() => {
      const element = document.querySelector(${JSON.stringify(field)});
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(element, ${JSON.stringify(value)});
      element.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await click("保存书签", "document.querySelector('.reader-navigation')");
  }

  const [{ id }] = await ipc("list_documents", {});
  const outline = await ipc("list_outline", { document: id });
  assert(okOutline(outline));
  await click("打开原文", card);
  await page(64);
  const bounds = () =>
    read(`(() => {
    const r = document.querySelector('.pdf-host').getBoundingClientRect();
    return [r.x, r.width, document.querySelector('.pdf-host').scrollTop];
  })()`);
  const before = await bounds();
  await click("导航");
  await waitFor(() =>
    read(
      `!!document.querySelector('.reader-navigation button[title="Measured curve"]')`,
    ),
  );
  assert.deepEqual(await bounds(), before);
  await activate('.reader-navigation button[title="Measured curve"]');
  await page(65);
  await activate('button[aria-label="阅读后退"]');
  await page(64);
  await activate('button[aria-label="阅读前进"]');
  await page(65);
  await activate('button[aria-label="新增书签"]');
  await name("架构图复核");
  await waitFor(() =>
    read(
      "document.querySelector('.reader-navigation')?.textContent.includes('架构图复核')",
    ),
  );
  const [bookmark] = await ipc("list_bookmarks", { document: id });
  assert.equal(bookmark.position.pageIndex, 64);
  assert.equal(bookmark.available, true);
  await activate('button[aria-label="重命名 架构图复核"]');
  await name("架构图 · 层级入口");
  await waitFor(() =>
    read(
      "document.querySelector('.reader-navigation')?.textContent.includes('架构图 · 层级入口')",
    ),
  );
  await click("历史", "document.querySelector('.reader-navigation')");
  await activate(".navigation-keep-history input");
  await waitFor(
    async () => (await ipc("get_navigation_history", { document: id })).keep,
  );
  assert.equal(
    await read(
      "document.querySelector('.reader-navigation [aria-current=location] small')?.textContent",
    ),
    "当前位置",
  );
  if (process.env.CLOUDEA_UI_SCREENSHOTS === "1") {
    const { data } = await send("Page.captureScreenshot", { format: "png" });
    await writeFile(
      ".runtime/research-r2-navigation.png",
      Buffer.from(data, "base64"),
    );
  }
  await click("← 返回书架");
  await click("打开原文", card);
  await page(65);
  await click("导航");
  await click("历史", "document.querySelector('.reader-navigation')");
  await waitFor(() =>
    read(
      "document.querySelector('.navigation-keep-history input')?.checked && document.querySelector('.reader-navigation')?.textContent.includes('Measured curve')",
    ),
  );
  await activate(".navigation-keep-history input");
  await waitFor(
    async () => !(await ipc("get_navigation_history", { document: id })).keep,
  );
  await click("目录", "document.querySelector('.reader-navigation')");
  await activate('.reader-navigation button[title="Starting point"]');
  await page(1);
  await click("查找");
  await read(`(() => {
    const element = document.querySelector('input[aria-label="查找正文"]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(element, 'Robustness');
    element.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await page(64);
  await activate('button[aria-label="关闭查找"]');
  await activate('button[aria-label="阅读后退"]');
  await page(1);
  await activate('button[aria-label="阅读前进"]');
  await page(64);
  await click("导航");
  await click("书签", "document.querySelector('.reader-navigation')");
  await activate('.reader-navigation button[title="架构图 · 层级入口"]');
  await page(65);
  await activate('button[aria-label="删除书签 架构图 · 层级入口"]');
  await waitFor(() =>
    read(
      "document.querySelector('.reader-navigation')?.textContent.includes('暂无书签')",
    ),
  );
  assert.deepEqual(await ipc("list_bookmarks", { document: id }), []);
  await click("← 返回书架");
  await waitFor(() => read(`Boolean(${card})`));
  console.log(
    "Native PDF outline, extracted heading, unchanged viewport, back/forward and editable encrypted bookmarks passed",
  );
}

function okOutline(items) {
  return items.some(
    (item) =>
      item.title === "1. Research methods" &&
      item.anchor.pageIndex === 63 &&
      item.level === 1,
  );
}
