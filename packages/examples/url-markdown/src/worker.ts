import { createMcpHandler } from "@plugkit/core";
import { createUrlMarkdownPlugin } from "./index.js";

export default createMcpHandler(createUrlMarkdownPlugin(), { exposure: "local" });
