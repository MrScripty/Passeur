export type ErrorCode =
  | "invalid" // the request or stored state breaks its contract
  | "unsupported" // well formed, but outside what this version handles
  | "unavailable" // a required program, file or capability is missing
  | "conflict"; // the request does not fit the current state

/** A failure with a meaning the caller can act on. Anything else is a defect. */
export class PasseurError extends Error {
  readonly code: ErrorCode;
  constructor(code: ErrorCode, message: string) {
    super(message);
    this.name = "PasseurError";
    this.code = code;
  }
}
