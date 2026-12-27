import { createServer, type AddressInfo, type Server } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { createMailer } from "../src/index.js";

const servers: Server[] = [];
afterEach(() => { for (const server of servers.splice(0)) server.close(); });

/** A mail server that answers the recipient with each reply in turn. It offers no TLS. */
async function smtp(...replies: string[]) {
  const seen = { connections: 0, messages: [] as string[] };
  const server = createServer((socket) => {
    seen.connections += 1;
    let data = false;
    let text = "";
    socket.on("error", () => undefined);
    socket.write("220 test\r\n");
    socket.on("data", (chunk) => {
      if (data) {
        text += chunk.toString();
        if (text.endsWith("\r\n.\r\n")) { data = false; seen.messages.push(text); socket.write("250 stored\r\n"); }
        return;
      }
      const command = chunk.toString().slice(0, 4).toUpperCase();
      if (command === "DATA") { data = true; text = ""; return socket.write("354 go\r\n"); }
      if (command === "QUIT") return socket.end("221 bye\r\n");
      if (command === "STAR") return socket.write("502 no TLS here\r\n");
      return socket.write(command === "RCPT" ? `${replies.shift() ?? "250 ok"}\r\n` : "250 ok\r\n");
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { seen, url: `smtp://127.0.0.1:${(server.address() as AddressInfo).port}` };
}
const message = { to: "owner@example.com", subject: "Hello", text: "Body" };
const mailer = (SMTP_URL: string | undefined, NODE_ENV: "test" | "production" = "test") => createMailer({ SMTP_URL, NODE_ENV, EMAIL_FROM: "PaySync <no-reply@example.com>" }, [5, 5]);

describe("email", () => {
  it("tries again after a temporary refusal, and sends once", async () => {
    const { url, seen } = await smtp("451 try later", "421 busy");
    expect(await mailer(url)(message)).toBe(true);
    expect(seen).toMatchObject({ connections: 3, messages: [expect.stringContaining("Subject: Hello")] });
  });
  it("stops at a final refusal, and after three tries", async () => {
    const gone = await smtp("550 no such user");
    await expect(mailer(gone.url)(message)).rejects.toThrow(/550/);
    expect(gone.seen.connections).toBe(1);
    const busy = await smtp("451 a", "451 b", "451 c", "250 ok");
    await expect(mailer(busy.url)(message)).rejects.toThrow(/451/);
    expect(busy.seen.connections).toBe(3);
  });
  it("cannot be made to add headers or recipients", async () => {
    const { url, seen } = await smtp();
    await mailer(url)({ ...message, subject: "Join Acme\r\nBcc: victim@example.com on PaySync" });
    expect(seen.messages[0]).not.toMatch(/^Bcc:/m);
  });
  it("refuses an unencrypted server in production, and reports when email is off", async () => {
    const { url, seen } = await smtp();
    await expect(mailer(url, "production")(message)).rejects.toThrow(/STARTTLS/);
    expect(seen.messages).toEqual([]);
    expect(await mailer(undefined)(message)).toBe(false);
  });
});
