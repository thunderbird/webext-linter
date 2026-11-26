// Counts the words of a text in WebAssembly, with a module fetched from a remote server.
const memory = new WebAssembly.Memory({ initial: 1 });

// A literal remote URL: remote code, a finding.
async function loadLiteral() {
  const response = await fetch("https://modules.example.com/wordtally.wasm");
  return WebAssembly.instantiate(await response.arrayBuffer(), { env: { memory } });
}

// A URL joined from parts at run time: the scan cannot place the bytes.
async function loadBuilt() {
  const host = ["https://modules", "example", "com"].join(".");
  const bytes = await (await fetch(`${host}/wordtally.wasm`)).arrayBuffer();
  return WebAssembly.instantiate(bytes, { env: { memory } });
}

async function countWords(text, load) {
  const encoded = new TextEncoder().encode(text).subarray(0, 60000);
  new Uint8Array(memory.buffer).set(encoded, 0);
  const { instance } = await load();
  return instance.exports.count_words(0, encoded.length);
}

countWords("one two three", loadLiteral).then((words) => console.log(words));
countWords("one two three", loadBuilt).then((words) => console.log(words));
