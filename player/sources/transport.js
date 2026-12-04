'use strict';

/* 给既有接口保留原始字节、响应头、超时和大小上限。 */
async function fetchBuffered(fetch, url, { method, headers, body, timeout, maxBytes, tooBig, timedOut, networkError }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(timedOut()), timeout);
  try {
    const response = await fetch(url.toString(), {
      method, headers, body: body || undefined, redirect: 'manual', signal: controller.signal
    });
    const chunks = [];
    let size = 0;
    if (response.body) {
      for await (const chunk of response.body) {
        size += chunk.byteLength;
        if (size > maxBytes) {
          controller.abort(tooBig());
          throw controller.signal.reason;
        }
        chunks.push(chunk);
      }
    }
    const responseHeaders = Object.fromEntries(response.headers);
    const cookies = response.headers.getSetCookie?.();
    if (cookies?.length) responseHeaders['set-cookie'] = cookies;
    return { status: response.status, headers: responseHeaders, body: Buffer.concat(chunks) };
  } catch (err) {
    throw controller.signal.aborted ? controller.signal.reason : networkError(err);
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { fetchBuffered };
