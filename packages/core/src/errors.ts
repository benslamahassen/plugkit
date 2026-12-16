export class ToolError extends Error {
  readonly code: string;

  constructor(message: string, options?: { code?: string }) {
    super(message);
    this.name = "ToolError";
    this.code = options?.code ?? "tool_error";
  }
}

export class HttpError extends Error {
  readonly status: number;
  readonly rpcCode: number | undefined;
  readonly headers: Record<string, string> | undefined;

  constructor(
    status: number,
    message: string,
    options?: { rpcCode?: number; headers?: Record<string, string> },
  ) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.rpcCode = options?.rpcCode;
    this.headers = options?.headers;
  }
}

export class ToolContent {
  readonly content: { type: "text"; text: string }[];
  readonly structuredContent: unknown;

  constructor(text: string, structuredContent?: unknown) {
    this.content = [{ type: "text", text }];
    this.structuredContent = structuredContent;
  }
}

export function toolText(text: string, structuredContent?: unknown): ToolContent {
  return new ToolContent(text, structuredContent);
}
