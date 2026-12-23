import { labelServer } from "./label-server.js";

const PORT = 4700;
labelServer().listen(PORT, "127.0.0.1", () => {
  console.log(`Open http://localhost:${PORT} and type what each invoice says. Every answer is saved at once. Ctrl+C stops.`);
});
