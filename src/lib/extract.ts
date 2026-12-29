const MAX_CHARS = 50_000;

/** Text of an uploaded file: PDF and DOCX are parsed, any other non-binary file is read as UTF-8. */
export async function extractText(buffer: Buffer, filename: string): Promise<string> {
  const ext = filename.split(".").pop()?.toLowerCase() || "";
  let text = "";
  try {
    if (ext === "pdf") {
      // The package root runs a self-test when bundled and throws; the library file does not.
      const mod = (await import("pdf-parse/lib/pdf-parse.js" as string)) as {
        default: (b: Buffer) => Promise<{ text: string }>;
      };
      // Copy first: a pooled Node Buffer shares memory, which the parser reads from the wrong offset.
      text = (await mod.default(Uint8Array.from(buffer) as Buffer)).text;
    } else if (ext === "docx") {
      const mammoth = await import("mammoth");
      text = (await mammoth.extractRawText({ buffer })).value;
    } else if (!buffer.subarray(0, 8000).includes(0)) {
      text = buffer.toString("utf-8");
    }
  } catch (err) {
    console.warn(`[extractText] ${filename}: ${(err as Error).message}`);
  }
  // Postgres rejects NUL characters.
  return (text || "").replace(/\u0000/g, "").slice(0, MAX_CHARS);
}
