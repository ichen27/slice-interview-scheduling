// The server side of Slice OS's kit, as this app uses it. Slice OS supplies the real one when
// it builds server.ts; this only tells the type checker what is there.
declare module "@slice/server" {
  /** A refusal with a status and a sentence the person, or their AI, is shown. Throw it. */
  export function refuse(status: number, message: string): Error;
  export function serve(app: {
    data?: Record<string, unknown>;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    tools?: Record<string, (input: Record<string, unknown>, asked: any) => unknown>;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    api?: Record<string, (asked: any) => unknown>;
  }): { fetch(request: Request, env: unknown): Promise<Response> };
}
