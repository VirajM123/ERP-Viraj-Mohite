import { buildWorkbook } from "./excelWorkbook.js";

self.onmessage = ({ data: { bytes, ...context } }) => {
  try {
    // The answer of the server is read here, so that the screen never has to hold every row.
    const data = bytes ? JSON.parse(new TextDecoder().decode(bytes)) : context.data;
    const pieces = buildWorkbook({ ...context, data });
    self.postMessage({ pieces }, [...new Set(pieces.map((piece) => piece.buffer))]);
  } catch (error) { self.postMessage({ error: error.message }); }
};
