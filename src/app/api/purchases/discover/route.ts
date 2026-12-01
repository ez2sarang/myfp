import { isSameOriginHeaders } from "@/lib/http/origin";
import { normalizeProductQuery } from "@/lib/purchase-search/products";
import { discoverProducts } from "@/lib/purchase-search/providers";
import { getViewer, viewerHasUsableName } from "@/lib/session";

const noStore = { "Cache-Control": "private, no-store" };
const maxBodyBytes = 4096;

function error(status: number, reason: string) {
  return Response.json({ error: reason }, { status, headers: noStore });
}

async function readBody(request: Request): Promise<{ payload: unknown } | { error: Response }> {
  const body = request.body;
  if (!body) return { payload: null };
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = "";
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      bytes += part.value.byteLength;
      if (bytes > maxBodyBytes) {
        void reader.cancel().catch(() => {});
        return { error: error(413, "body-too-large") };
      }
      text += decoder.decode(part.value, { stream: true });
    }
    return { payload: JSON.parse(text + decoder.decode()) as unknown };
  } catch {
    return { payload: null };
  } finally {
    reader.releaseLock();
  }
}

export async function POST(request: Request) {
  if (!isSameOriginHeaders(request.headers, process.env.AUTH_URL)) return error(403, "origin");
  const viewer = await getViewer();
  if (!viewer) return error(401, "unauthorized");
  if (viewer.status !== "active" || !(await viewerHasUsableName(viewer.id))) return error(403, "inactive");
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") return error(415, "content-type");
  const size = request.headers.get("content-length");
  if (size && Number(size) > maxBodyBytes) return error(413, "body-too-large");
  const parsed = await readBody(request);
  if ("error" in parsed) return parsed.error;
  const query = normalizeProductQuery(parsed.payload);
  if (!query) return error(400, "query");
  return Response.json(await discoverProducts(query, request.signal), { headers: noStore });
}
