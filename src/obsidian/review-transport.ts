import { request } from "node:https";

// Obsidian's requestUrl has no cancellation signal. Margin's desktop review transport can abort.
export function sendReview(body: string, secret: string, signal?: AbortSignal) {
  return new Promise<{ status: number; body: unknown }>((resolve, reject) => {
    const connection = request("https://api.openai.com/v1/responses", {
      method: "POST", signal,
      headers: {
        Authorization: "Bearer " + secret,
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(body),
      },
    }, response => {
      const status = response.statusCode ?? 500;
      if (status >= 400) {
        response.resume();
        resolve({ status, body: null });
        return;
      }
      response.setEncoding("utf8");
      let raw = "";
      response.on("error", reject);
      response.on("data", chunk => { raw += chunk; });
      response.on("end", () => {
        try { resolve({ status, body: JSON.parse(raw) }); }
        catch { reject(new Error("Could not read the response from OpenAI.")); }
      });
    });
    const timer = setTimeout(() => connection.destroy(new Error("OpenAI review timed out.")), 90_000);
    connection.on("close", () => clearTimeout(timer));
    connection.on("error", error => {
      reject(signal?.aborted || error.message === "OpenAI review timed out."
        ? error : new Error("Could not connect to OpenAI. Check your connection and retry."));
    });
    connection.end(body);
  });
}
