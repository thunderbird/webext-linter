// Runs a worker whose code is a string: allowed only because the CSP names blob:.
const source = "self.onmessage = (e) => self.postMessage(e.data.length);";
const worker = new Worker(URL.createObjectURL(new Blob([source], { type: "text/javascript" })));
worker.postMessage("hello");
