// Tiny CDP driver: evaluate JS in the app webview and optionally screenshot a clip.
import fs from "node:fs";

const port = process.env.CDP_PORT || "9403";
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const page = list.find((t) => t.type === "page");
const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0;
const pending = new Map();

ws.addEventListener("message", (event) => {
  const msg = JSON.parse(event.data);
  if (msg.id && pending.has(msg.id)) {
    pending.get(msg.id)(msg);
    pending.delete(msg.id);
  }
});
await new Promise((resolve) => ws.addEventListener("open", resolve));

function send(method, params = {}) {
  const messageId = ++id;
  return new Promise((resolve) => {
    pending.set(messageId, resolve);
    ws.send(JSON.stringify({ id: messageId, method, params }));
  });
}

async function evaluate(expression) {
  const res = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (res.result?.exceptionDetails) throw new Error(JSON.stringify(res.result.exceptionDetails));
  return res.result?.result?.value;
}

const [, , mode, ...rest] = process.argv;

if (mode === "eval") {
  console.log(JSON.stringify(await evaluate(rest.join(" ")), null, 2));
} else if (mode === "shot") {
  const [out, clipJson] = rest;
  const params = { format: "png", captureBeyondViewport: true };
  if (clipJson) params.clip = { ...JSON.parse(clipJson), scale: 1 };
  const res = await send("Page.captureScreenshot", params);
  fs.writeFileSync(out, Buffer.from(res.result.data, "base64"));
  console.log(`wrote ${out}`);
}
ws.close();
