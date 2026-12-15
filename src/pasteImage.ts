// Colar imagem em arquivos que aceitam imagem (Markdown): a imagem vai para
// `assets/` ao lado do arquivo e o texto ganha um `![](assets/...)` relativo.

/** Arquivos em que colar uma imagem vira um link para ela. */
export const acceptsPastedImage = (path: string) => /\.(md|markdown|mdx)$/i.test(path);

const EXT_BY_MIME: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/bmp": "bmp",
  "image/svg+xml": "svg",
};

/** A primeira imagem do clipboard de um evento de paste, se houver. */
export function imageFromPasteEvent(e: ClipboardEvent): Blob | null {
  const items = e.clipboardData?.items;
  if (!items) return null;
  for (const item of Array.from(items)) {
    if (item.kind === "file" && item.type.startsWith("image/")) {
      const file = item.getAsFile();
      if (file) return file;
    }
  }
  return null;
}

/** Plano B para o WebKitGTK, que às vezes não põe a imagem no evento: lê o
 *  clipboard pela API assíncrona. Null se não houver imagem ou se negar. */
export async function imageFromClipboardApi(): Promise<Blob | null> {
  try {
    const items = await navigator.clipboard.read();
    for (const item of items) {
      const type = item.types.find((t) => t.startsWith("image/"));
      if (type) return await item.getType(type);
    }
  } catch {
    // sem permissão ou sem suporte: segue sem imagem
  }
  return null;
}

const pad = (n: number) => String(n).padStart(2, "0");

/** Onde gravar a imagem colada em `docPath` e como citá-la no texto. */
export function pastedImageTarget(
  docPath: string,
  mime: string,
  now = new Date(),
): { absPath: string; relPath: string } {
  const slash = docPath.lastIndexOf("/");
  const dir = docPath.slice(0, slash);
  const stem = docPath.slice(slash + 1).replace(/\.[^.]+$/, "") || "imagem";
  const safeStem = stem.replace(/[^\p{L}\p{N}._-]+/gu, "-");
  const stamp =
    `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-` +
    `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const ext = EXT_BY_MIME[mime] ?? "png";
  const relPath = `assets/${safeStem}-${stamp}.${ext}`;
  return { absPath: `${dir}/${relPath}`, relPath };
}

export async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let bin = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}

/** Caminho absoluto de um `src` relativo de imagem, a partir do documento.
 *  Null para URLs (http, data, blob...) e caminhos que já não são relativos. */
export function resolveLocalImage(docPath: string, src: string): string | null {
  if (!src || /^[a-z][a-z0-9+.-]*:/i.test(src) || src.startsWith("//")) return null;
  let rel = src.split(/[?#]/)[0];
  try {
    rel = decodeURIComponent(rel);
  } catch {
    // mantém como veio
  }
  const base = rel.startsWith("/") ? [] : docPath.split("/").slice(0, -1);
  for (const part of rel.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") base.pop();
    else base.push(part);
  }
  return "/" + base.filter(Boolean).join("/");
}
