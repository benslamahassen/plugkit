import { createMcpHandler } from "@plugkit/core";
import { createGithubTriagePlugin } from "./index.js";

const plugin = createGithubTriagePlugin();

export default createMcpHandler(plugin, { exposure: "local" });
