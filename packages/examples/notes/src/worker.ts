import { createMcpHandler } from "@plugkit/core";
import { createNotesPlugin } from "./index.js";

export default createMcpHandler(createNotesPlugin(), { exposure: "local" });
