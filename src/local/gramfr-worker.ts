import { check_json, initSync } from "gramfr-wasm";
import type { GramfrReply, GramfrRequest } from "./gramfr";

globalThis.onmessage = ({ data }: MessageEvent<GramfrRequest>) => {
  const { id } = data;
  let reply: GramfrReply;
  try {
    if ("wasm" in data) {
      initSync({ module: data.wasm });
      reply = { id, result: [] };
    } else {
      reply = { id, result: JSON.parse(check_json(data.text)) };
    }
  } catch (error) {
    reply = { id, error: error instanceof Error ? error.message : String(error) };
  }
  globalThis.postMessage(reply);
};
