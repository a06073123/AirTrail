const BOARDING_PASS_FORMATS = [
  'Aztec',
  'PDF417',
  'QRCode',
  'DataMatrix',
] as const;

let wasmUrl: string | null = null;
let readerPromise: Promise<typeof import('zxing-wasm/reader')> | null = null;

function locateWasm(path: string, prefix: string) {
  if (path.endsWith('.wasm') && wasmUrl) return wasmUrl;
  return prefix + path;
}

function loadReader() {
  readerPromise ??= (async () => {
    try {
      const [reader, wasm] = await Promise.all([
        import('zxing-wasm/reader'),
        import('zxing-wasm/reader/zxing_reader.wasm?url'),
      ]);
      // The package default locateFile fetches the wasm from jsDelivr.
      wasmUrl = wasm.default;
      reader.prepareZXingModule({
        overrides: {
          locateFile: locateWasm,
        },
      });
      return reader;
    } catch (error) {
      readerPromise = null;
      wasmUrl = null;
      throw error;
    }
  })();
  return readerPromise;
}

export async function readBarcodeTexts(
  input: Blob | ImageData,
): Promise<string[]> {
  const { readBarcodes } = await loadReader();
  const results = await readBarcodes(input, {
    formats: [...BOARDING_PASS_FORMATS],
    maxNumberOfSymbols: 4,
  });
  const texts: string[] = [];
  for (const result of results) {
    // Keep trailing spaces. BCBP field padding is part of the payload.
    const text = result.text.replace(/^\uFEFF/, '').replace(/[\r\n\t]/g, '');
    if (text.trim() && !texts.includes(text)) texts.push(text);
  }
  return texts;
}
